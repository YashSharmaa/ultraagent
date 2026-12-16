<a id="top"></a>

<div align="center">

<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/brand/lockup-dark.svg" />
    <img src="public/brand/lockup.svg" width="380" alt="UltraAgent" />
  </picture>
</h1>

### An AI agent for your work that you message.

No app to install. It lives in your chat, does the long work in the background,<br />
and asks before anything it can't undo.

[Website](https://ultraagenthq.com) · [Run it](#run-it) · [Before you run it](#before-you-run-it) · [How it's built](#how-its-built) · [Questions](#questions) · [Licence](#licence)

</div>

UltraAgent is a self-hosted, source-available AI agent for your work that you message in a chat app (Telegram today). It sorts your inbox, finds time on your calendar, writes documents and decks, makes short videos from your photos, researches in the background and browses with a real browser, and it asks before anything it can't undo. It is free for personal use under the PolyForm Noncommercial License 1.0.0.

> [!NOTE]
> UltraAgent was built by two of us and run as a private beta until December 2026. We no longer host it. The code is here instead, free for personal use: you run it yourself, on your own server, with your own keys.

## What it does

| Capability                      | What you get                                                                                          |
| ------------------------------- | ----------------------------------------------------------------------------------------------------- |
| **Chats like a person**         | Short replies and reactions. It reads photos, voice notes and files.                                  |
| **Works in the background**     | Research and long jobs run out of sight, and a judge checks every claim against what was read.        |
| **Browses with a real browser** | It opens sites, searches and fills in forms. Booking or paying on a site always needs your yes.       |
| **Makes documents**             | PDFs, Word files, sheets and decks, sent back in the chat.                                            |
| **Knows your work**             | Connects mail and calendar, remembers what you tell it, and reminds you.                              |
| **Codes on your files**         | A sealed code machine with no network, for data and files you send.                                   |
| **Built to be trusted**         | Every vendor sits behind a switch that is off until you turn it on, and a ledger records what it did. |

It talks on Telegram today. iMessage and WhatsApp channels are in the code; each needs its own provider account.

## How it's built

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/architecture-dark.svg" />
    <img src="docs/diagrams/architecture.svg" width="100%" alt="System architecture, top to bottom: people and other agents reach the ingress; the door checks consent and the market's gate; the turn asks the model and runs its tools; long work runs as background jobs checked by a judge; everything is kept in Postgres, with an audit ledger beside it." />
  </picture>
</p>

1. **You send a message** in a chat app.
2. **The door** checks consent and the market's gate. Every vendor sits behind a port and is switched per market; anything unknown is denied.
3. **The turn** asks the model, runs its tools and saves each step.
4. **Long work** runs as background jobs: research, a real browser, a sealed code box, watches. A judge checks their claims.
5. **The reply** goes back as cards and files. A ledger records every action, and telemetry never records words.

| Layer          | What lives there                                                  |
| -------------- | ----------------------------------------------------------------- |
| `config/`      | The control plane people edit: markets, features, tools, settings |
| `core/`        | Pure logic and the ports. No vendor, framework or database        |
| `adapters/`    | The only place a vendor's SDK, model name or host appears         |
| `compose/`     | The composition root: builds the gated ports for a market         |
| `agent/`       | The agent itself: instructions, tools, channels, subagents        |
| `app/`, `web/` | The web pages: sign-up, account, trust, ops                       |

[Architecture](docs/architecture.md) is the binding contract the code is held to.

## Run it

You need Node 24, pnpm 11, Postgres 16 or 17 on your machine for the test bot (`brew install postgresql@17`, or the Debian or Ubuntu package; elsewhere set `LOCAL_PG_BIN` to the folder that holds `pg_ctl`), Docker for a deployment and the code machine, a Telegram bot token of your own, and keys for the model and tool services you want it to use.

```sh
git clone https://github.com/YashSharmaa/ultraagent.git
cd ultraagent
pnpm install
cp .env.example .env.local   # then put your own keys in it
pnpm ctl doctor              # names each adapter's missing keys; --production names what a server needs
pnpm dev:telegram            # a test bot on long polling
pnpm check && pnpm build     # the checks every change passes
```

> [!TIP]
> `pnpm ctl doctor` names the adapters' missing keys, and `pnpm ctl doctor --production` what a real server needs, so start there. Everything is denied until it is switched on: `pnpm ctl explain --market <id> --port <port>` says why something is off.

`pnpm dev:telegram` stops until `.env.local` sets `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET_TOKEN` (`openssl rand -hex 32`) and `OPENAI_API_KEY`, and your shell exports `SECRET_ENCRYPTION_KEY` (`export SECRET_ENCRYPTION_KEY="$(openssl rand -base64 32)"`, kept somewhere safe). A few names are read from your shell and never from `.env.local`: the block near the top of `.env.example` lists them, `SECRET_ENCRYPTION_KEY`, `BETTER_AUTH_SECRET` and `INTERNAL_SUBJECTS` among them, and the bot names any it finds in the file. It answers only the people in `INTERNAL_SUBJECTS`: after your first message it prints your id and the line to export. Its throwaway database and run record live in `../.local`, beside the clone and outside it; set `LOCAL_STATE_DIR` to put them elsewhere (`LOCAL_PG_DIR` moves the database alone).

No model answers until you record, in `attestations` in `config/control-plane.ts`, what you checked in your own vendor accounts: for OpenAI, `openai-org-data-sharing`, that "Share inputs and outputs with OpenAI" is Disabled in your organisation's data controls. None ships, and each one lapses after 90 days. `pnpm ctl doctor` names each one missing and exactly what to check, and `pnpm ctl explain --market au --port llm` shows the model chain once it is in. [Architecture](docs/architecture.md) section 5 says why.

The test bot raises to `internal` only the markets whose next step is `beta` or that take invited testers: Australia, Canada, Ethiopia, India, New Zealand, Singapore and the US. A number from anywhere else lands in a market that serves nobody; to test from another country, set `CONTROL_PLANE_OVERRIDES` yourself (`localOverrides` in `scripts/telegram/local-run.ts` shows the shape).

UltraAgent was built for one deployment, ours, and it shows: expect to read [the deployment guide](docs/deployment.md) before it runs for you. It is a real system with a large test suite, not a starter kit.

## Before you run it

UltraAgent acts for people: it reads mail, browses, sends messages and runs code. Know these first.

- **You are the operator.** Your server, your keys, your database, and the people you let in. It sends nothing to us.
- **Everything starts off.** On a fresh clone every country's market stands at `waitlist`, `hold` or `deny` and serves nobody. Only the development market answers, and a production server refuses it. `pnpm ctl doctor --production` names what a real server still needs.
- **`internal` is wide.** Setting a market to `internal` turns on nearly every feature for everyone it serves: the people in `INTERNAL_SUBJECTS` and any tester you admit with `pnpm ctl beta accept`. For the listed people it also lifts the rate limit and abuse guard. There the browser works on real sites and, with the person's yes, presses buttons that book, order or cancel (it never types a card), hands a store's own UPI payment or a cash-on-delivery order to their phone, fills sign-ins from their vault, and runs code jobs. Payments, stored cards and a few others stay off even there. In production that list is refused until you set `INTERNAL_SUBJECTS_ACK`.
- **Never run `NODE_ENV=development` or `test` on a host other people can reach.** Development mode fills in missing secrets with fallbacks and drops that acknowledgement.
- **Money stays in test mode.** Payment rails are off for everyone, and `pnpm ctl payment-rails` is the only way to turn one on. At `internal` a person can still pay a store themselves, on their own phone (see above).
- **Sign-in codes are on.** `loginCodes` is on by default: with the person's yes each time, it reads a sign-in code from their own connected mail. Filling in sign-in forms and authenticator codes from a vault (`loggedInErrands`) is off below `internal`, and on at `internal`. In `us` and `ca` the vault fills also open at `beta` and `live`, for everyone in that market, once you record its sign-off (`us-cfaa/counsel-signs-hosted-login`, `ca-criminal-code-342-1/keep-colour-of-right-evidence`) with `pnpm ctl signoff`; each fill still asks the person.
- **The browser says what it is.** It names itself an AI agent's browser. Nothing solves a CAPTCHA: a challenge is handed to the person. The page reader keeps per-site limits but does not read `robots.txt`, so decide whether that suits the sites you point it at. A market may name an http proxy its browser leaves through (`browser.egressProxy`, none by default), so sites see that country; the browser still says it is an AI agent's.
- **Code runs only in a sealed machine.** `codeExecution` needs the runner with gVisor. It has no network, and it never falls back to running on your host.
- **The screen for planted instructions is on only at `internal`.** Above it, pages, mail, documents and tool results reach the model unscreened, and only the approval rules stand in the way. Set `contentScreenConfig.enabled.otherwise` to `true` in `config/settings.ts` to screen them everywhere; the guard (`openai-guard`) needs `OPENAI_API_KEY` and the `openai-org-data-sharing` attestation.
- **The app catalogue ships empty.** No connected app is offered until `pnpm apps:catalogue` reads the catalogue with your own key.
- **Phone calls are not wired.** The code for an outbound call desk is here, but no vendor is listed and no tool places a call.
- **Reading a conversation is audited.** `pnpm ctl break-glass open` is the product's one way to read one, and it writes to the ledger first. Whoever holds the database and its keys can still read it directly, so guard both.
- **The words are ours until you change them.** The Privacy policy and Terms in `config/public-pages.ts`, the contact addresses there, the hosting facts and web addresses in `config/settings.ts`, and the waitlist and invite mail's words (`welcomeLetter` in `core/control-plane/types.ts`) describe the beta we ran. Before anyone but you uses your deployment, replace them with your own.

## Docs

| Read this                            | For                                           |
| ------------------------------------ | --------------------------------------------- |
| [Architecture](docs/architecture.md) | The binding contract: layers, ports, the gate |
| [Deployment](docs/deployment.md)     | Running it on your own server                 |
| [AGENTS.md](AGENTS.md)               | The rules for working in this code            |
| [Contributing](CONTRIBUTING.md)      | How to send a change                          |
| [Security](SECURITY.md)              | How to report a problem privately             |
| [Changelog](CHANGELOG.md)            | What changed                                  |

## Questions

### Is UltraAgent open source?

Not in the OSI sense. It is source-available: the code is public, and free for personal and other noncommercial use under the PolyForm Noncommercial License 1.0.0. Commercial use needs a licence from us.

### What does it need to run?

A server of your own with Docker, Node 24, pnpm 11 and Postgres, and your own keys for the model and the services you connect. Everything starts switched off: see [Run it](#run-it) and [Before you run it](#before-you-run-it).

### Which chat apps does it work in?

Telegram today. iMessage and WhatsApp channels are in the code; each needs its own provider account.

### Can I use it at work, or in a product?

For yourself, yes. Inside a business, for customers or in a paid product, write to [hello@ultraagenthq.com](mailto:hello@ultraagenthq.com) first: that needs a licence.

## Licence

UltraAgent is free for personal and other noncommercial use under the [PolyForm Noncommercial License 1.0.0](LICENSE) (SPDX: `PolyForm-Noncommercial-1.0.0`).

**Commercial use needs a licence from us.** That covers using it inside a business, offering it to customers, or building it into a paid product or service. Write to [hello@ultraagenthq.com](mailto:hello@ultraagenthq.com) and tell us what you have in mind.

Parts of this repository come from other projects and keep their own licences: see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and [`licenses/`](licenses/).

## Who made it

UltraAgent is made by [Yash Sharma](https://github.com/YashSharmaa) and [Dhruv Oberoi](https://github.com/oberoidhruv).

<div align="center">

[Back to top](#top)

</div>
