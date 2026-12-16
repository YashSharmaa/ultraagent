# Working in this code

This file is the guide for people and coding agents who work in UltraAgent's code. [CONTRIBUTING.md](CONTRIBUTING.md) says how to send a change; this file says what the code is held to.

UltraAgent is an AI agent for your work, that also helps with everyday things, which people message in their chat apps (Telegram, iMessage through Linq, WhatsApp built but off), with no app to install. It chats briefly like a person, reacts, reads photos, voice notes and files, searches, remembers, runs background tasks with a judge that checks every claim, browses with a real Chromium (booking and paying always need the person's yes, bound to the amounts), connects mail and calendar, and makes documents.

**Where things are**

- [README.md](README.md): what it is, at a glance, and how to run it.
- [docs/architecture.md](docs/architecture.md): the binding contract. If the code and that file disagree, fix one of them in the same change. Decision ids in it and in comments (`G1`, `HX30` and the like) name entries in the project's own decision record, which is not part of this repository.
- [docs/deployment.md](docs/deployment.md): hosting it yourself, and what has and has not been run.
- [CHANGELOG.md](CHANGELOG.md): what changed.
- [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and `licenses/`: the code and assets that come from other projects.

**Rules that hold everywhere**

- Ports and adapters, with the layer law below. Every vendor sits behind a port and is gated per market. Features are deny by default.
- Never train on anyone's data, and keep data in-country where a market needs it. A vendor whose declaration sets no limit on what it keeps reaches a person's words only at `internal`.
- Code you bring in from elsewhere (ported or copied) must be MIT, Apache-2.0 or BSD; never port GPL, AGPL or SSPL. Your own contributions are licensed as [CONTRIBUTING.md](CONTRIBUTING.md) says. Dependencies: permissive licences pass, and weaker copyleft only where `tools/policy-checks/licence-policy.ts` names the package (`pnpm check:licences`).
- Nothing answers a challenge (a CAPTCHA, a code sent by text or email, a check that a person is there): it is handed to the person with the page's link; an authenticator code is typed from the vault only where `loggedInErrands` is on. The product's own browser always says it is an AI agent's (BR1), and no browsing is stealthy.
- Payments and real money rails are off by default and use test mode only (`pnpm ctl payment-rails`). A code machine's hard caps and its denied network hold at every status, `internal` included (decision HX21).
- Never print or commit a secret. Keys live in `.env.local`, which git ignores.
- One env file and one settings file. Declare every environment variable once, in the env module (`shared/environment`) and `.env.example`, and read it only through the env module. A linked git worktree reads its main checkout's `.env.local`. A bot's deployment may keep a second file that holds only its runtime wiring (`botWiringNames` in `shared/environment/layers.ts`), and a key put beside the wiring there stops the bot, naming it. A package script that reads keys loads both layers through the preload `shared/environment/load-env.ts`, never Node's own `--env-file` (LEV1; `tests/local-development.test.ts` holds it), and drizzle-kit's `db:*` scripts read `DATABASE_URL_UNPOOLED` alone, through `db/env/migration.ts`. Every cross-cutting parameter of the config layer (a threshold, limit, cap, timeout, switch or offset) lives in one settings file, `config/settings.ts`, typed, commented and grouped by area, and domain files import from it; `core/` and an adapter's vendor facts are exempt by the layer law. A few older per-module config files remain: never add a new one.
- A bare yes to any offer of ours runs its tool: every offer source has a row in `tests/agent/messaging/offer-sources.test.ts`, which a new source does not compile without (F88, decision KA4).
- Never loosen a test to make it pass, and never weaken a test of a safety check. Fix the code.

**How work ships**

- `main` holds verified code only. Work on a branch (`feature/<name>`, `fix/<name>` or `chore/<name>`) and reach `main` through a pull request.
- Before handing off a change, run `pnpm check`, `pnpm build` and `pnpm check:eve-build` (the bot's own `eve build` with the build heap, which `pnpm build` does not run), and the real-stack `pnpm test:e2e-*` lanes the change touches.
- Any change to the content screen (`core/content-screen`, `adapters/content-screen`, `contentScreenConfig`), the guard (`openai-guard`, its policy, the lanes' relay in `scripts/lib/own-guard.ts`), the browser's request policy (`requests.ts`, `pageRequestAllowed`, `browserRequestPolicy`) or the browser worker (`agent/subagents/browser-agent`, `adapters/browser`, `core/browser`) also runs `pnpm test:e2e-browser` in full, and merges only on all of its scenarios passing (BRF5).
- A change that touches made media (a made GIF, `send_reaction_gif`, `make_video`, made sound, `core/media/made-*`, the channel's file routes, `agent/lib/documents/files.ts`' `sendMadeFile`, or the code machine's image) also runs `pnpm test:e2e-made` in full, with the local runner up: the whole path from the ask to what reaches the channel (SNX5, HKC5).
- `pnpm test:e2e-gate` and `pnpm test:e2e-telegram` are the smoke lanes: run each in full for any change that reaches a turn.
- Every lane screens what it reads with the same hosted guard people's reads are screened by (`openai-guard`), and no lane, gate or script starts a local model. Run a lane with its own `OPENAI_API_KEY` in the shell: `scripts/lib/own-guard.ts` starts a relay in the lane's process, so the guard's question reaches OpenAI on that key, under the lane's guard budget (`GUARD_BUDGET_USD`, $0.50 by default), while every other model call stays on the lane's fakes. A guard that cannot be reached, a spent budget, or anything but the guard's question leaves the read unscreened, never clean. A lane whose front sends every model call to the real vendor (`vendor: "real"`) takes the guard, memory search and the page reader that way too.
- The shipped control plane records no vendor attestation, so a market a lane raises would deny every adapter that rests on one, the model's included. Every lane that raises a market lays the made-up operator's rows (`tests/helpers/made-up-attestations.ts`, dated the day it runs) into its own server's `CONTROL_PLANE_OVERRIDES` through `laneAttestations()` in `scripts/lib/lane-attestations.ts`, and a new lane does the same; the evals and the model gate that raise a market in process (`scripts/case-eval.ts`, `scripts/due-eval.ts`, `scripts/eq-model-gate.ts` and the like) record none and need your own attestations in `config/control-plane.ts`.
- A whole test run (`pnpm test:app`, so `pnpm check`) and every `pnpm test:e2e-*` lane take a machine-wide gate lock (decision B2T1): a gate runs alone, lanes run beside each other but never beside a gate, and a run of named files takes nothing. `node --experimental-strip-types scripts/gate-lock.ts status` shows who holds it, and `... clear` removes a holder whose process is gone.
- A gate that builds once and hands that built copy to its lanes still gives `e2e-ops`, `e2e-portal` and `e2e-reach` a build of their own, because a shared `pnpm build` copy's web app proxies to the agent's default port (4274) and not the lane's, and runs `e2e-rights` on a copy of its own, because it edits and rebuilds the tree it is given.
- A new lane or eval lands with its entries in `.github/semgrep/triage.json`: `pnpm scan:semgrep` fails on a finding the list does not name, and a real-stack harness's own proxy is one (`direct-response-write`).
- Files under `agent/subagents/code-agent/skills` and `deploy/sandbox-image` are inputs of the code machine's built image: a change there, even a comment, fails the image tests until the image is rebuilt, so a change that does not rebuild the image leaves them alone.
- On a shared local runner (the Podman machine `ultra-runner` in `docs/deployment.md`), remove only the images, containers and volumes you created, by name: never `podman image prune`, `system prune`, `system reset` or an `rmi` of what someone else made. `build.sh check` tags each image the lock records `localhost/sandbox-image:lock-<arch>-<id>` so a pinned image survives a later build (HX211); a rebuild takes FFmpeg's pinned files from your own copy, named by its full path in `SANDBOX_FFMPEG_MIRROR`.
- A change that brings a release to `main` updates `CHANGELOG.md`.

**Testing it yourself**

- `pnpm dev:telegram` runs a test bot on long polling, on a bot token of its own, with you listed in `INTERNAL_SUBJECTS`. It refuses a token whose webhook another deployment holds (`scripts/telegram/webhook-owner.ts`).
- `pnpm dev:telegram:tunnel --via cloudflared` does the same with every link it sends reachable from your phone, through a way in pointed at the development ingress (`scripts/lib/live-gate.ts`, whose route table `scripts/lib/ingress/routes.ts` mirrors `deploy/Caddyfile`), with the web app running beside the agent once `BETTER_AUTH_SECRET` and `SECRET_ENCRYPTION_KEY` are exported in your shell. `--hostname t.<domain>` makes it a named tunnel, `--via tailscale` Funnel, `--via edge` a droplet edge of your own (`deploy/edge/`). It is off unless `LIVE_TUNNEL` or `--via` names one; behind a vendor's edge use test accounts only, and the vault stays closed there.
- `pnpm ctl doctor` names the adapters' missing keys, and `pnpm ctl doctor --production` every key and sign-off a real server needs; it also names an env file line nothing reads (by its number) and a name the shell sets over the file (by name). `pnpm ctl keys` asks each vendor whether its key still answers, once per key.
- `pnpm test:e2e-sim` is the whole-system test. `pnpm test:e2e-acceptance` replays the acceptance tests on the made-up files `ACCEPTANCE_FILES` names.

# eve Agent App

This project uses the eve framework: an agent is a directory of files under `agent/`, and eve compiles and runs it.

For a content-only change to the root agent's identity, purpose, tone, or response guidelines, edit its existing authored instructions. This project's live in `agent/instructions.ts` and the files under `agent/instructions/`. You do not need to read the framework docs for a content-only instructions change. A fresh project already has its selected model in `agent/agent.ts`; preserve that file unless the user asks to change the model.

## Read the docs before writing code

```sh
ls node_modules/eve/docs
```

Start with the package's own `docs/README.md`: it maps each task to the page that covers it. Read that page before authoring tools, connections, channels, skills, subagents, schedules, or deployment. In a workspace or local package install, resolve the installed `eve` package location first. If the package docs are missing, use https://eve.dev/docs.

Use a bounded authoring loop:

1. Read the relevant page and inspect only files you will modify or need to imitate.
2. Stop discovery once the file location, imports, and definition shape are clear. Implement the smallest complete behavior the user requested.
3. Run one narrow verification. Expand investigation only when it fails or the request needs project-specific details.

Follow links or inspect public types only when the routed page leaves the task unanswered. Do not recursively glob `node_modules`, enumerate the entire docs tree, or read unrelated scaffold files when the direct path is known. Package-manager links can hide files from recursive glob tools even though direct reads work.

## Prefer an existing integration

When a task names an external product or service, search the registry before implementing its integration. For a generic capability, author a tool instead.

```sh
eve registry search <query> --json
eve registry view <item>
```

Prefer items whose `implementation` is `native`; use Chat SDK adapters when no native channel fits. `registry view` links the item's documentation.

Install without driving interactive prompts:

```sh
eve add <item> --non-interactive
```

Exit code 0 means setup completed, 1 failed, and 2 needs an answer or a prerequisite. On exit 2, run the `next.command` from the final NDJSON event. For a non-secret question, replace its `<JSON value>` answer placeholder with the answer you collected; string values need JSON quotes. Never pass a secret in `--answer`. See `install-integrations.mdx` in the eve package's docs for setup prerequisites.

## Deployment

This deploys by self-hosting, from `compose.yaml`, and [docs/deployment.md](docs/deployment.md) says how and what has not been run. Vercel is not supported, and a production server there refuses to start. Do not use `eve link` or `eve deploy`.

## Validate the change

Run the validation the task requests. When it does not establish the behavior you changed, run the narrowest relevant check.

## Repository contract

- The repository root owns the single Next.js application, Eve agent, and shared UI contract.
- People use chat, and there is no web chat. The one page a person may start from is the sign-up page at `/` and `/i/<invite>`: it asks the mobile number alone on every device (SMS1). Where the number's market has `smsSignUp` on and a code sender has its keys, it says a text will be sent, Continue texts a six-digit code (`/portal/code`, past the gate, the pumping guard and the limits of `signUpCode` in `config/settings.ts`), and only the right code (`/portal/verify`: once, in the page that asked, 10 minutes, 5 tries, kept only as a hash) shows a way into the chat, a fresh single-use link, good for 10 minutes, that carries the proved number sealed beside it to the first chat that opens it, which then asks only their yes under words that name the number masked, and only that yes lets them in on it, without the chat keeping it as its own (SMS10); where no code can be sent, Continue shows the way in as before and the chat's own share-number button proves the number (SMS4). It shows no chat link, QR code or deep link before that; where the number's market is not open to them it puts the number on the waitlist behind its box, with an email only if they add one, and shows none at all; it opens no session, sets no cookie, and binds nothing but through that link's proof or the person's own message proving the number (`agent/channels/portal.ts`, `core/portal/form.ts`, `core/portal/code.ts`, `db/services/sign-up-code.ts`, decisions FI1 to FI6, OBW1 to OBW8, SMS1 to SMS16; only the iPhone's iMessage button's own tap, posted to `/portal/tap`, is a yes, OBW6). Once in, the chat asks their name where nothing gives one and, later and once, their email (SMS7). Someone already chatting may sign in on the web at `/account/signin` with their number and a six-digit code sent to their own chat, good once for 10 minutes in the browser that asked, and at `/account` find one simple page (decisions ACW1 to ACW9): their chats to open (`/account/chat`) and the agent's own email address; their name to change, their number masked and never changed on the web, and their email; every app they may connect in one list, Google first, each connected only through the Mini App's guarded path (`connectLink`, decisions UIW1 and UIW2, or `mintAppLink`) and disconnected as chat does; that their data is never trained on or sold, and how to forget; and disconnecting every app, or deleting the account with a fresh code from their own chat as the yes, which starts the chat's own erasure (`agent/channels/account.ts`, `db/services/web-sign-in.ts`, decisions FCO1 to FCO12). Every signed-in page carries a floating dock of four places, the vault (`/vault`, drawn only where the deployment serves it, LND5), People (`/account/people`: requests to accept or not, the people they are connected with, a single-use link to connect, and agent to agent with Pause), Invites (`/account/invites`: a founder's own invite link, ten places, each given only when the friend's own chat proves the number typed on the visit that carried it; testers have no invites, FD2) and Settings (`/account`), and a menu with Memory, their chat and Log out (`agent/channels/places.ts`, `core/brand/dock.ts`, decisions WD1 to WD21). The rest of the web app is `/trust`, `/ops`, `/waitlist`, the vault's page, the memory page (`/memory`) and the status backend (`/status`, its form and `/status/v1`), and a browser gets a session only by that sign-in or by spending a one-time link a turn sent to its owner (`db/services/web-grants.ts`). `agent/channels/eve.ts` serves an operator's token and a development server on this machine, and no person. Browser execution belongs only to the declared browser-agent subagent's flat tool surface under `agent/subagents/browser-agent/tools`. The one exception only looks: the coordinator's `show_page` opens a public address through the gated `BrowserPort`, scrolls, takes up to 3 pictures and closes, pressing and typing nothing (decision SW7).
- Two surfaces serve other agents, never a person and never a web chat (decision AGP1): the MCP server at `/mcp`, which a person's own MCP client signs in to as them, and A2A at `/.well-known/agent-card.json` and `/a2a`, where another agent reaches one of our people only through a handle they turned on, and its request becomes one message in their own chat that does nothing by itself. What they publish for discovery, the signed agent card, its key set (`/.well-known/jwks.json`) and the OAuth metadata documents (`/.well-known/oauth-protected-resource/mcp`, `/oauth/client.json`), is public, about nobody and names no vendor (`agent/channels/discovery.ts`, `core/agent-protocols/`, the `agentDiscovery` switch). Text that arrives on either surface is untrusted, screened and taints the session, and an approval is only ever answered in the person's own chat. The MCP server is our own stateless JSON-RPC handler (`agent/channels/mcp-server.ts`, not Eve's `mcpChannel`, decision AGB-p3-1), serving `agent_start`, `agent_get`, `agent_cancel` and `agent_list` and no `agent_update`; its own authorization server (`agent/channels/oauth.ts`, `db/services/oauth-grants.ts`) signs a client in through `/account/signin` and the person's yes from a one-time link sent to their own chat, opened on a page our code writes (`/oauth/allow/<token>`), and an app is disconnected in chat (`agent-app-disconnect`) or on `/account` (the `mcpServer` switch). A2A answers a calling agent only at `/a2a/v1/u/<handle>`, proved by a token it signed with its own origin's key (`agent/channels/a2a.ts`, the `a2aInbound` switch), and our agent reaches another agent only through the `agent-peers` port, its card verified on its own origin, with the person's yes to each message (`agent_ask`, the `a2aOutbound` switch). Our agent calls other agents' MCP servers only from the vetted list in `config/mcp.ts`, through `agent/connections/vetted.ts` and the approval hook `mcpApproval` (HX87, the `mcpConnections` switch).
- Keep each worker browser tool's schema and implementation together. Every worker tool that acts on a page or reads one reaches the browser through `BrowserPort`, via `standingBrowser` in `lib/standing.ts`, which first takes the owned browser (`ownedBrowser` in `lib/session.ts`, so the market decides each call) and then checks where the browser stands (BW40): a tool never calls `ownedBrowser` itself, and `tests/source/browser-standing.test.ts` holds new tools to it. No tool runs a script a model wrote. A tool that can press something either goes through `actGate` in `lib/commit.ts` or refuses a press that commits (decision BW3). Do not add a browser vendor extension, a root browser connection or a direct vendor client.
- `agent/subagents/browser-agent/lib` is for code genuinely shared by worker tools. Group a shared worker domain in a lower-case folder, such as `trace/domains.ts` or `autofill/provider.ts`; do not use it as a holding area for a tool's one-off logic.
- Validate runtime environment variables through `shared/environment`. An adapter never reads the environment: it declares the variables it needs and compose hands it only those. A missing one makes that adapter unavailable, which `pnpm ctl doctor` names. The names are fixed in `docs/architecture.md` section 11.
- Sessions live in the Postgres world. `pnpm dev` runs `pnpm exec bootstrap` for you. Any other database needs it once, and again whenever `@workflow/world-postgres` changes.
- Run `pnpm check`, `pnpm build` and `pnpm check:eve-build` before handing off changes.

## Git and GitHub

`main` holds verified code, and changes reach it through pull requests from `feature/`, `fix/` or `chore/` branches. [CONTRIBUTING.md](CONTRIBUTING.md) has the rest: one thing per pull request, and a fix with a test that fails without it.

## Layer law

`docs/architecture.md` is the binding contract. If code and that file disagree, fix one of them in the same change. Lint enforces these layers, so do not weaken a rule to pass. Fix the code.

- `config/` is the human-edited control plane. It imports only `core/control-plane`.
- `core/` is pure: no vendor SDK, framework, database driver, `process` or Node builtin. It imports only `core/`, `zod` and allow-listed pure utilities (`tools/oxlint/architecture/vendor-policy.ts`).
- `adapters/<port>/<vendor>/` is the only place a vendor SDK, wire format, model name or host may appear. An adapter imports `core/ports/*` and `core/control-plane/types`, and never another adapter or `shared/`.
- `compose/` is the composition root and the only module that imports `adapters/`. It builds policy-gated ports for a market.
- `agent/` imports `core/`, `config/`, and from `compose/` only `stack`, `door` and `production`, never `adapters/`. It names no vendor SDK, apart from the older integrations listed in `tools/oxlint/architecture/vendor-policy.ts`, a list that may only shrink. `app/` and `web/` read the product name from `config/` and never import `compose/` or `adapters/`.
- Production code imports no test path and nothing from a path no layer owns, including `node_modules` by file path and symlinks. A new top-level folder needs a line in `tests/source-layout.test.ts`.
- No module-level mutable state in `core/` or `adapters/`. A shared process serves many users, so state lives on an instance the composition root owns.
- Every adapter exports a data-handling declaration in `definition.ts`. State nothing stronger than the evidence. Once built, an adapter also needs a `contract.test.ts` that calls `describeAdapterContract` from `tests/helpers/adapter-contract.ts`.
- `pnpm check:vendor-strings` scans `core/`, `agent/` and `db/` for vendor models and hosts, and `pnpm check:brand` keeps the product name in `config/control-plane.ts` alone. Their allowlists in `tools/policy-checks/` may only shrink.

## Control plane

`config/control-plane.ts` decides what runs where. It reads the vendor stacks from `config/stacks.ts` and the feature switches every market starts from from `config/features.ts`, each under a size cap of its own (decision HKA1), and the tools table from `config/tools.ts` (WX2). Every decision is a pure function in `core/control-plane/`, evaluated in order: market status, toggle, rules, data policy per feature, cell, availability. Any failure denies, and unknown means deny.

```sh
pnpm ctl explain --market au --port llm   # each adapter and the exact reasons
pnpm ctl doctor                           # does every live market resolve? names what to fix
pnpm ctl doctor --file-only               # the file alone, with no env or database, as `pnpm check` runs it
pnpm ctl keys [--json]                    # one free status call per vendor key the stacks use: answered, refused, unreachable or no free probe. Exit 1 on a refused key. Never in pnpm check (GDB3)
pnpm ctl doctor --public-url <origin>     # also asks every kind of route from outside, and the workflow queue route
pnpm ctl doctor --production [--market us]  # every key and sign-off still missing. Exit 1 on what stops a server
pnpm ctl list-markets
pnpm ctl get markets.au.status
pnpm ctl set markets.au.channels.imessage.enabled false --reason "Vendor incident"
pnpm ctl unset markets.au.channels.imessage.enabled --reason "Recovered"
pnpm ctl payment-rails on --market us --status internal --reason "..."   # the one way a rail that moves money comes on, test mode only. Off everywhere by default (BK13); refused where a closed-beta tester or a live place waits (CBA14)
pnpm ctl compliance --market in [--json] [--for beta|live]   # every obligation, what blocks what
pnpm ctl signoff --obligation in-cert-in/point-of-contact --by "..." --evidence <url> --expires 2027-06-01
pnpm ctl beta invite --market au [--hours 48]   # one single-use invite to a market standing at beta. The only way a tester is listed in production (LB2)
pnpm ctl beta revoke <invite id | w-ref> --reason "..."  # takes an invite back, and a spent one's tester off the list
pnpm ctl beta waitlist [--reveal <w-ref|l-ref> --reason "..."] [--remove <l-ref> --reason "..."]   # the number waitlist by w-ref and masked number, and the landing site's list by l-ref, masked email, whether its welcome note went (sent <day>, due or not sent), its invite (not sent, sending, sent <day> open until <day>, failed, ran out, link taken back, in since <day>, place taken back), whether it is blocked (this lead or its domain) and the blocked domains (--json gives {entries, leads, blockedDomains}); --reveal shows one, --remove takes a lead off, each on the ledger (CBT7, JWL12)
pnpm ctl beta waitlist --invite <l-ref> [--hours 168] --reason "..."   # a lead's own single-use link, as /ops/waitlist makes one, mailed by the minute sweep; the person's own chat proving the number typed on its page gives the place, in their own market where it takes testers, inside the one ceiling (WLA1, WLA2, WLA13)
pnpm ctl beta waitlist --block <l-ref> | --unblock <l-ref> | --block-domain <domain> | --unblock-domain <domain> --reason "..."   # a lead, or every lead at or under a domain (never a personal-mail one), never invited, an open link or unspent place taken back; on the ledger, a domain by its hash (WLA8, WLA9, WLA13)
pnpm ctl beta accept <w-ref | +number> --reason "..." [--as founder] [--send] [--cohort ...] [--days 30]   # a place bound to that number in any market the file does not refuse (a sanctions regime reaches it, fully or partly; the model vendor refuses it; no country's market), inside the file's one ceiling on every place (closedBeta.placesCeiling): their own market where the file reads it as theirs, raised to internal by the place's own row where it stands at waitlist and keeping every rule of its own; else a seat in the closed beta's market of places alone, held markets, a stricter residency and vendor-unconfirmed countries included, with nothing of their own market opened (CBA4, CBA8, CBA14). Without --send it sends nothing: prints the email to send by hand and any address the entry left by its first letter and domain only, marked unproven, deleted as the place is given (CBT20, OBR6). With --send it mails that email from the product's own sender (closedBeta.acceptanceSender on the agent-mail domain) before the address is deleted, on the ledger by a hash of it, and refuses, changing nothing, where the person's own market's data policy keeps the mail vendor out (OBR6). Testers get what the founders get (FD2, CBT1)
pnpm ctl beta check <+number>              # where a number falls, where a place would go, places left of the ceiling. Writes nothing, keeps no number
pnpm ctl beta list [--market closed-beta]  # every place, with the market a seat is from
pnpm ctl beta set <invite | w-ref> --reason "..." [--level founder|tester] [--day <dollars>|tester] [--window <days>|none] [--off <feature,...>] [--on <feature,...>] [--pause | --resume]   # one place's own terms, one transaction, on the ledger; founder level is the market's day and no window, never an operator's powers (CBA12)
pnpm ctl beta stop <market> --reason "..."   # a kill for the closed beta's places from one market: its listed testers and anyone seated from it are turned away on their next call; a row naming only what it stops, which no later file can lapse (CBA10)
pnpm ctl unset markets.<market>.beta.placesStopped --reason "..."   # take a row's kill away, on the ledger (CBA14); one the environment set holds over every row
pnpm ctl beta resend <invite id>           # the acceptance email once more, where --send could not send it; the address is kept until it goes (CBA14)
pnpm ctl beta card <invite id> [--json]    # one tester's cohort, window, invites left and state, and nothing about who they are
pnpm ctl beta notices [--market <id>]      # the window lines due now, and whether a founder has said go
pnpm ctl beta end [--market <id>] [--apply --reason "..."]   # testers whose window has ended; --apply takes each off the list
pnpm ctl beta extend <invite id> --days <n>   # more days for one tester's window
pnpm ctl beta report [--market <id>] [--json]   # each market's and cohort's invites, testers floored as /ops is
pnpm ctl beta packs [--market <id>]        # the sector watch packs, and which hooks our reader can back
pnpm ctl vendor-countries [--apply --reason "..."]   # the model vendor's country list against ours. Exit 1 when a served country is gone (LB4)
pnpm ctl incident open --markets in,us --summary "..."       # clocks and who to tell. Sends nothing
pnpm ctl incident notified <id> --to CERT-In --reason "..."   # a person told them, on the record
pnpm ctl rollout                          # every market by wave, and what stands in its way
pnpm ctl audit verify                     # chains, checkpoints and the copies outside. Exit 1 on tampering
pnpm ctl audit export --out <folder>      # a signed evidence bundle
pnpm ctl audit anchor-gap <checkpoint> --by "..." --reason <code>   # a lost copy outside, on the ledger, once the next copy proves it (HKB2)
pnpm ctl audit cell-move <checkpoint> --by "..." --reason <code>   # the deployment's cell changed at that checkpoint, on the ledger, once its link and both signatures prove it (OPH1)
pnpm ctl trace <id>                       # one timeline, from a trace id, a turn key or a message id
pnpm ctl provenance <message id>          # a delivered message, its tool calls and what they read
pnpm ctl slo                              # measured against section 6. Exit 1 on a miss
pnpm ctl cost --by market                 # spend, and how many calls nobody could price
pnpm ctl crisis-report --year 2027        # referrals by US state, and nothing else
pnpm ctl crisis-report --year 2026 --reviewed-by "..."   # someone has looked, so that figure can go up. Nothing is published before this
pnpm ctl age reverse --channel telegram --id <id> --reason "..."   # lift a wrong under-age reading, and say what stays paused
pnpm ctl age erase --channel telegram --id <id> --reason "..."     # an operator decides someone's data goes. Nothing else does that but them
pnpm ctl cases                            # signs of work on patients, each with a 30-day clock
pnpm ctl vendor-items [sweep]             # what we made at ElevenLabs still kept there, from our record. Exit 1 past 48 hours
pnpm ctl vendor-items cleared --kinds sound,music --before <time> --reason <code>   # marks those cleared by hand on its website, on the ledger first (A2E1)
pnpm ctl waitlist notify --market <id> [--send --expect <n>]   # tell a live market's list once, by chat, once that market's sign-off is recorded. A dry run by default (C3A2)
pnpm ctl rights list [--open]             # every rights request and its clock. Exit 1 if one is overdue
pnpm ctl rights schedule --market in      # what is kept for how long there, and why
pnpm ctl rights receipt <id>              # check a deletion receipt's signature. Exit 1 if it fails
pnpm ctl rights replay-erasures [--from <file>]   # delete again whoever came back with a restored backup, from the list kept outside the database. Exit 1 if it is missing, cut or changed
pnpm ctl rights erasure-list ship|export --out <file>|verify   # put on that list what it lacks, copy it sealed, check it
pnpm ctl break-glass open --conversation <id> --by "..." --reason <code> --hours 1   # the one way to read a conversation. On the ledger
pnpm ctl imessage setup                   # the "(AI)" on the name iMessage offers to save
pnpm ctl imessage webhook --url <address> --env-file <path>   # point Linq here. Its signing secret goes in that file
pnpm ctl telegram setup --webhook <address>                   # point Telegram here, and set the bot's name
```

`set` validates the whole config in a transaction, audits actor, path, old and new value, reason and time, and running processes pick it up within seconds. Effective config is the file, then the `CONTROL_PLANE_OVERRIDES` JSON env var for an emergency kill with no database, then database rows, then the env's kills again, so nothing stored undoes one. An entry that cannot apply is refused and reported, and the ones beside it still apply.

A database row turns things off and tightens, except that a row may give a closed-beta place to a named number from any market the file does not refuse (sanctioned fully or partly, refused by the model vendor), up to the file's ceiling (`pnpm ctl beta accept`, CBA1 to CBA14); a held market itself still cannot be opened by a row. Loosening what the file promises (`dataPolicy`, `rules`, `gated`, `attestations`, `tools`, `devOnly`, a market's countries or regimes, a new market, lifting a hold) takes a reviewed deploy, and `set` refuses it, as it does a move above what a market's obligations allow. So does any wording (`product`, `pages`, `copy`, a market's `disclosure`, `notices`, `safety.crisisResource`, `decline.text`) and quiet hours, the daily cap, opt-out days, reporting states, `age.deleteBelow`, `retention.auditMonths` and `subdivision`: see decisions G1 to G4. An env entry that opens a denied or unreviewed market is refused and stops the boot.

A process that has never read its kill switches serves nothing, and a server that cannot read or apply them at boot exits.

Legal limits are data: one file per regime in `config/regimes/`, every country a market through `buildMarkets` in `config/markets.ts`, and what differs about a market in `specifics` in `config/control-plane.ts`. A market that runs ahead of its obligations stands at `waitlist` at run time, whatever it is set to. A new `automated` obligation names a control in `config/regimes/controls.ts`, whose function and test `tests/compliance/controls.test.ts` checks exist, and `pnpm check:controls` runs each named test and fails unless it passed. These are readings, not legal advice, so no comment or copy says a law is met.

`/trust` says only what `publicStatement` in `core/compliance/public-record.ts` works out from what is running, and `config/public-pages.ts` holds words about kinds of vendor and no fact about one, and the Privacy policy and Terms that the app's `/trust/privacy` and `/trust/terms` and the landing site's `/privacy` and `/terms` all render (ruling R10, decision UIP1), so a claim there cannot drift and the two never differ. `/ops` reads, needs `OPS_ACCESS_TOKEN` and its own cookie and not a user's session, and writes each view to the ledger before it reads: start a new page with `openOperatorView`, and show a column with no check in the database through `ShownCode`. A React key reaches the page, so never key on a value from such a column. Its writes beyond signing in are two. The first is the prompt registry's (the registry design's D1, step 2; decisions PRG117 to PRG127): propose, approve, activate and roll back, on `/ops/prompts/<id>`'s own forms, posted to `POST /ops/prompts/change/<id>` from our own origin with a token drawn for that change, by a founder signed in to that sitting with a six-digit code sent to their own chat (`/account/ops/signin` and `/account/ops/code` on the agent's side, which alone can send one; the shared token is still asked for every page, and never makes a founder's say by itself, since their cookie and form tokens are signed under a key that takes `BETTER_AUTH_SECRET` too, PRG125), each through `db/services/registry-change.ts`, the functions `pnpm ctl prompt` calls, on the audit ledger with the founder as actor. A kill stays a command. The second is a founder's change to the landing site's list, from `/ops/waitlist` (the list newest first, each email masked to its first letter and domain, never a name; each invite in words and whether it is blocked; filtered by its address: all, not invited, invited, blocked, work email or personal email, by the settings' personal-mail list, WLA11; a pop-up per lead, a native popover with no script; a Blocked domains panel), posted to `POST /ops/waitlist/change` behind the same checks in the same order, with a token bound to `waitlist-lead/<l-ref>` and the change, or for a domain typed in the panel to `waitlist-domains` and the change (WLM30 to WLM35): invite, take off, block or unblock a lead, or block or unblock an email domain, each the function `pnpm ctl beta waitlist` calls, on the ledger as the founder, and every outcome, a refusal or a failure included, answered by the page with a sealed notice. The pop-up asks the hours and a reason and no market, and says which countries a place can be given in now (WLA7); a domain blocked from a lead's row is read on the server from that lead's own email, never from the form, and a personal-mail domain is never blocked whole (`blockWaitlistLead`, `blockWaitlistDomain`, WLA8, WLA9). The invite is `inviteWaitlistLead`, the lead's own single-use link (WLA1: no market at beta is needed), on the ledger as the founder, its code sealed on the lead until the minute sweep mails it in the 'ready' note (`agent/lib/messaging/waitlist-invite.ts`, in the welcome notes' day's room), and the person's own chat proving the number typed on the sign-up page's visit that carried it gives the place (`placeThroughVisit`, WLA2); the removal is the command's own `leaveWaitlistLead`. `tests/ops/read-only.test.ts` names every write the console makes and fails on any other. A person's own number is asked only at `/` and `/i/<invite>` (sign-up), `/account/signin`, `/waitlist`, and in a chat through the channel's own share-my-number button at the door (`agent/lib/messaging/onboarding.ts`; FI4, PO1), and a founder's on `/ops/prompts/<id>`, for the console's changes (PRG117); the waitlist's consent only at `/waitlist`, in the sign-up page's own waitlist box (OBW2), and at `POST /waitlist/lead`, which the landing site's form posted to until 2026-12-16 and which now takes a post from the deployment's own origin alone (JWL1, JWL5). Each number door writes nothing until the number's market is known to keep a list; the landing site's list knows no country and keeps a name and an email, sealed, from anywhere, for 12 months from the last join or until the person leaves, a founder removes it, or an account that holds that email is deleted; giving a place does not remove it (JWL1, JWA9). A join whose form showed today's consent (its `agreed` field, the consent's digest) is sent one welcome note by the agent's minute sweep, from the deployment's mail sender, within a day; a page published before sends no `agreed` and gets none (WLM1 to WLM3). A lead a founder invites from `/ops/waitlist` is mailed that invite once by the same sweep, never dropped for being late (WLM31).

Every model-facing tool is listed in `tools` in `config/tools.ts` (read into `config/control-plane.ts`; decision WX2), with the port it needs and its effect class. An irreversible one cannot reach the framework without a row on the audit ledger, whatever it does, so a new one needs no audit code of its own. It does need an `approval` that always asks: `tests/control-plane/tool-chokepoints.test.ts` walks every tool on every agent and fails if it has none. To name what it is on the ledger, add it to `toolEvents` in `agent/lib/audit/capture.ts`. A tool whose port has nothing the market may use comes off the request, so one kill reaches the wire, and a tool that is not listed is never offered. Add new tools there. A tool that is not a read also says in `slots` what each of its arguments is (`recipient`, `payee`, `amount`, `url`, `date`, `id`, `words`), or `{}` if none can do harm by itself, and `tests/control-plane/tool-table.test.ts` fails without it. Give it `slotApproval` from `agent/lib/messaging/taint.ts`: on a session that has read something, a value it cannot show came from the person asks, with the value shown (`core/safety/provenance.ts`, section 8).

## Code organization

- Treat `shared` as a narrow contract boundary, not a default destination for application code. A file belongs there only when at least two of `agent`, `app`, `web`, and `db` consume it; put database access in `db/services`, agent behavior under `agent`, and route or section behavior with its route.
- Do not add a generic `modules` layer. Give code a concrete owner and colocate it there. A route section owns its section components, forms, and local parsing; split it only when the files have distinct responsibilities.
- Prefer one cohesive call-site file for code used once. Do not add dependency containers, server wrappers, or files solely to make a unit test easier to mock. The port law is the sanctioned exception: ports, adapter definitions and the composition root in `compose/` are real domain contracts, not test seams.
- Mock imported modules at their owning or external boundary in tests. Prefer real behaviour: a fake vendor HTTP server and real wiring over heavy mocks. Do not export mutable dependency bags, dependency setters, reset hooks, or other test-only seams from production modules; keep production exports limited to application behavior and real domain contracts.
- Use lower-case file and folder names. When several files share a domain prefix, make that prefix a folder and name files for their role, such as `trace/domains.ts` rather than `trace-domains.ts`. Do not introduce camel-case filenames.
- Avoid catch-all names such as `manager`, `store`, `helpers`, or `utils` for feature ownership. Reuse an existing narrowly named boundary or place the code at the concrete owner instead.

## Design system

Before planning or changing product UI:

- Build from the primitives in `web/components/ui` and the semantic `type-*`
  typography utilities defined in `app/styles/brand/typography.css`.
- Preserve the current `components.json` primitive base and local extensions;
  add new primitives with the official shadcn CLI.

## Type ownership

- Keep each TypeScript concept anchored to one source of truth.
- Before adding a `type` or `interface`, search for an existing owning export,
  schema-derived type, model inference, or function/value type that can be
  reused or derived.
- Prefer inference for implementation details and contextual callbacks.
- Add a named type only for a real domain concept, public boundary, validation
  source, or meaningfully reused composition.
- Do not mirror schemas, database rows, router inputs or outputs, SDK payloads,
  library exports, or function results with parallel interfaces.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
