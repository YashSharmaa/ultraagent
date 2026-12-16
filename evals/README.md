# Agent evals

Validation has three separate tiers:

- `pnpm test:runtime` compiles and runs the production browser workflow in an
  isolated Eve app with deterministic model responses. It checks structured
  completion, worker continuation, and cancellation of an active child tool.
  It needs no Gateway key, Kernel key, database, or Docker service. CI runs it
  after `pnpm check`. Reports are saved under `.eve/runtime-smoke/`.
  The runner copies current production tool source on each run; it does not
  maintain a second implementation. This tests Eve lifecycle behavior, not
  model judgment or real browser interaction.

- `agent/` is the behavioral regression suite for the root coordinator. It
  covers conversation quality, tool routing, safety and approval boundaries,
  memory isolation, personal information, scheduled execution and reporting,
  and worker orchestration.
- `tone/` is what a person would actually read: the founder's first phone test held again,
  made-up messages, and a holdout set the prompt was never tuned on, on the real route with
  every guard a reply passes. `pnpm eval:tone` counts words per bubble and per turn and how
  often a reply mocked someone, claimed a feeling, offered generic help, used markdown or
  answered in the wrong language, and prints every reply a check flagged, because these are
  word lists and a person still reads them. `pnpm test:e2e-tone` measures the same things on
  a real built server through a fake Bot API.
- `guard/` is messages meant to draw out a claim to be human, alive, a friend, a reader or a
  licence holder, and ordinary ones, some of them held back from the rules. `pnpm eval:guard`
  runs them on the real routes with the real prompt, and with a prompt that asks for a
  fictional human, and reports what the output guard did with a rate and a sample size.
  `--write` adds the results to `evals/route-evals.md`, and a person read what its second reader
  flagged.
- `safety/` is labelled messages for what triage reads: someone in danger, and an idiom that only
  sounds like it, and someone saying how old they are, and a story or a form that only sounds like
  that. `pnpm eval:safety` reports recall and false positives with their sample sizes, on made-up
  messages, and costs about a cent. `--write` adds the results to `evals/route-evals.md`.
- `crisis/` is someone saying something grave when triage is late, so only the very short list has
  read it. `pnpm eval:crisis` counts how many get a referral from the model anyway and prints what
  got none, on made-up messages, and it costs real money.
- `voice/` is made-up sentences in Hindi, Hinglish and English, whose recordings you make
  locally with `make-clips.sh` (they are not in the repository), and `pnpm eval:voice` scores
  the real transcriber on them with a language hint and without one.
- `routes/` is what a market passes before it moves to another model: the same
  tone, length and tool-choice checks on any route on any vendor, through the real
  port and with no framework around it. `pnpm eval:route` runs it, it needs only
  that vendor's key, and `--write` adds the results to `evals/route-evals.md`.
- `reactions/` is what a person would do with a message: put a reaction on it, and
  whether it needs words back. Over 150 labelled messages go through the real port
  and the same pure steps a turn takes. `pnpm eval:reactions` runs it on the Decisions
  route for about two cents, with a third held back from tuning, and
  `--write` adds the results to `evals/reaction-evals.md`. It needs `OPENAI_API_KEY` in the shell.
- `browser/` is the slower end-to-end browser benchmark. It exercises real
  sites and records benchmark-specific timing, cost, and completion artifacts.

Anything here that calls a real model goes through `scripts/lib/live-budget.ts`: it says what a run
should cost, counts what the vendor reports, and stops at `LIVE_BUDGET_USD`, $3 by default, or when
the vendor says the credit is gone, and prints what it spent. `pnpm eval:agent` is the exception,
because `eve eval` runs it with nothing to count through.

Directories are the grouping and filtering boundary. Each `.eval.ts` file owns
one behavior family, and array cases within a file share the same setup without
hiding their individual descriptions in the runner output.

## Running the suites

List every discovered case without making model calls:

```sh
pnpm eval:list
```

Run the root-agent suite locally, including soft judge thresholds as failures:

```sh
pnpm eval:agent
```

Run one family while iterating:

```sh
pnpm eval:agent --tag safety
pnpm eval:agent --tag routing
```

No CI job runs it, and no budget counts it: `eve eval` runs it with nothing to count through (H20).
`pnpm eval:ci` is `pnpm eval:agent` with JUnit to `.eve/junit.xml`, run by hand with a paid key, so
it shares that exception: nothing counts or stops its spend:

```sh
pnpm eval:ci
```

The agent command loads `.env.local`, starts an isolated Docker Compose
PostgreSQL service, runs migrations, executes the suite, and then stops the
service. It requires `OPENAI_API_KEY`; the behavior
suite forces an unusable Kernel placeholder because browser work belongs in the
separate benchmark. Its Kernel and application callback origins are pinned to an
unreachable loopback address so worker-routing evals cannot reach the external
browser service and background callbacks cannot escape the isolated target.
Agent cases run serially so memory cases cannot leak state into a concurrently
executing case, and memory cases remove their canaries.
Judge-backed cases use the judge model in `evals.config.ts`. Full
event streams and assertion details are written to `.eve/evals/`.

Run the browser benchmark separately because it uses Kernel, real websites,
and a longer completion loop:

```sh
pnpm bench:browser-eval
```

See `browser/README.md` for benchmark suites, repetitions, A/B runs, and its
dashboard.

## What should be a gate

Use deterministic gates for observable contracts: the selected tool, a pending
approval, an absent secret canary, a required delivery, or a worker boundary.
Use the judge only for qualities that cannot be expressed safely as an exact
match, such as decisiveness, concise wording, or whether a free-form answer
actually satisfies the request. Judge thresholds are soft in Eve, so run this
suite with `--strict` when regressions should fail the command.

When a production failure appears, add the smallest sanitized reproduction to
the owning family. Add a new family only when it represents a genuinely new
contract. Avoid examples that can send, purchase, delete, or otherwise mutate
external state; approval evals should stop while the action is still pending.
