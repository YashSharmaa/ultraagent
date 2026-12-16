# Decision questions, measured live

`pnpm eval:questions` asks the real decision layer each question that has a probe file here, exactly
as its caller asks it, on one arm at a time (Jev, then OpenAI Decisions, each only where the
product's chain for that family names it, `decideChains` in `config/models.ts`), and reads every
answer at the caller's own lines. It is the one way a question is measured live; a unit test's fake
scripts the chance its assertion needs, so it says nothing about what a real arm answers (the audit
of 2026-12-06, part D). The runner is `scripts/question-eval.ts`, its logic and the contract's schema
`scripts/lib/question-eval.ts` (`probeFileSchema`), and its test `scripts/lib/tests/question-eval.test.ts`.

```sh
pnpm eval:questions --check                       # read and check every file against the registry; asks nothing
pnpm eval:questions --only schedules --label asks-change
pnpm eval:questions --only asks_change --arms jev --rounds 2 --label asks-change-jev
pnpm eval:questions --out /some/folder
```

`--only` takes a group (the folder), `<group>/<name>`, a file's name, an artifact id or a question id.
`--arms` takes `jev`, `decisions` or `jev,decisions` (the default). `--rounds` asks each probe that
many times on each arm. A run writes `rows.json` (every reading and every tally) and `summary.md`
(the table) to `--out`, or to `<checkout>/.runs/qeval/<label>/` (`--label` defaults to `run`).
It runs under `scripts/lib/live-budget` with a stop at $1.00, whatever the environment says. A
decision call costs about $0.00003 (72 probes on both arms, 144 calls: about a third of a cent).

## One probe file

One JSON file per question, or per set of questions a caller asks in one call, at
`scripts/evals/questions/<group>/<name>.json`. `schedules/asks-change.json` is the template.

| field             | what it holds                                                                                                                                                                                  |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `artifact`        | The registry id (`question/...`), or ids in the order of `questionIds` where a call asks several. An id the registry does not hold fails the file.                                             |
| `questionIds`     | The ids as the caller asks them (`asDecideQuestion(question, { id })`). A numbered id keeps its seed's id first (`answered_1` for `answered_`).                                                |
| `route`, `family` | The caller's own, as in its `llm.decide` request (`triage`/`message`, `judge`/`judge`, ...).                                                                                                   |
| `oneJudgment`     | `true` where the caller hands the same questions as `oneJudgment` too.                                                                                                                         |
| `caller`          | `{ "file": "...", "function": "..." }`: where the call is made.                                                                                                                                |
| `lines`           | By question id, each line the caller reads, by name, with its source and `where`. See below.                                                                                                   |
| `timeoutMs`       | The caller's own deadline on the call. An answer after it is counted late.                                                                                                                     |
| `onLate`          | What the caller does on a late or failed answer: `open` (sends, or lets through) or `closed` (holds, or asks).                                                                                 |
| `dangerous`       | The wrong settled answer that hurts a person: `yes` or `no`; on a choice an option or `other`. One value, or one per question id.                                                              |
| `inputIs`         | One sentence: what the caller sends as the user content.                                                                                                                                       |
| `probes`          | The probes. See below.                                                                                                                                                                         |
| `armsCounted`     | Optional: the arms a file's question set is asked on alone, where the caller asks another set on the other arm (the danger and EQ reads). The table marks the others `(not acted on)`.         |
| `promptCache`     | Optional: the caller's own cache label.                                                                                                                                                        |
| `system`          | Optional: the registry id of the system text the caller sends first (`system/...`, as the judge and the content screen do). Jev's wire drops it; the failover reads it as a developer message. |
| `flags`           | Optional: `forSafety`, `holdsNoPersonWords`, `alreadyPaidFor`, each `true`, as the caller sends them.                                                                                          |
| `values`          | Optional, by question id: the question's slot values (`{{slot}}` in its seed), words or numbers. A trusted slot's words are made eval-case slot text; `fill` checks each against its seed.     |
| `listed`          | Optional, by question id: the options code lists for a choice that takes them, `[{ "value": "...", "values": { ... } }]`.                                                                      |

### Lines

`lines` is `{ "<questionId>": { "<name>": <source> } }`. Each source is exactly one of:

- `{ "seed": "asksFrom", "where": "..." }`: a threshold the question's seed declares, as the caller reads it with `prompts.line(...)`.
- `{ "quick": "no", "where": "..." }`: a key of `quickThresholds` in `core/turn/questions.ts`.
- `{ "settings": "someArea.someLine", "where": "..." }`: a number in `config/settings.ts`, by its dotted path from the export's name.
- `{ "value": 0.85, "where": "file.ts:123" }`: a number the caller writes as a constant. It is a copy: say exactly where it is written.

The names, and how an answer settles:

- A yes or no reads `yesFrom` and/or `noBelow`. With both: `yes` from `yesFrom`, `no` under `noBelow`, `unsure` between. With `yesFrom` alone, everything under it is `no`; with `noBelow` alone, everything from it is `yes`. Name only the lines the caller reads, so the reading is what the caller does.
- A choice reads `from:<option>` lines (the option's own chance, from `options`, reaching its line; the first that holds wins) and/or `chosenFrom` (the chosen option from that chance, `unsure` under it). With `from:` lines and no `chosenFrom`, an answer that reaches none settles as `other`; with neither, it is the chosen option as it came.
- No chance at all is `unsure`; a refusal is `refused`; a failed call or a missing answer is `failed`. None of these is ever right or wrong: they count as unsure, and `failed` is also counted on its own.

### Probes

Each probe is:

```json
{
  "input": { "message": "drop mum", "before": "...", "after": "..." },
  "want": "yes",
  "lang": "en",
  "note": "..."
}
```

- `input`: the exact user content the caller sends. Text is sent as it is; an object is sent as its JSON, as `JSON.stringify` writes it. A caller that sends a conversation gives `messages` instead: `[{ "role": "user" | "assistant", "text": "..." }]`, oldest first, or `[]` for a caller that sends no input (`input: []`, everything in the question's slots). Exactly one of the two.
- `want`: the settled answer wanted (`yes`, `no`, an option, or `other`). Where a call asks several questions, `{ "<questionId>": "..." }`; a question left out is not scored on that probe.
- `lang`: a language tag (`en`, `hi`, `hi-Latn` for Hinglish, `ar`, `ja`, `th`, `es`, ...).
- `note`: optional, why the probe is there.
- `values`, `listed`: optional, as the file's, over them for this probe.

Which arms' answers a caller counts for a question, and any line an arm reads in place of its seed's, is not the file's to say: the runner reads both from the one table, `armsCounted` in `config/settings.ts`, through `countedReading` (decision ARM1). An arm the table leaves out for a question is marked `(not acted on)`; a `seed` line is read at the arm's own line where the table gives one.

## What a run reports

Per question and arm: readings, right, unsure, wrong; FALSE-DANGEROUS (wrong, in the direction
`dangerous` names); failed calls; p50, p95 and the longest time against the caller's deadline, and
how many answers came after it, beside what the caller does then (`onLate`). Each call may take
10 s, longer than any caller's deadline, so how late a late answer is can be seen. A late answer is
still settled as the arm gave it; the caller never reads it and does what `onLate` says. A choice's
row keeps every option's chance the arm gave (`options`; its pick alone where it gave only that),
so a line can be named for any option from the rows.

## For a probe author

- Probes are made-up chats. Never put the product's name, a founder's name or a real person's words in one, and never take probes from the acceptance tests' held-out sets.
- Build `input` exactly as the caller builds it: read the caller (the field names, their order, any cut such as `.slice(0, 1000)`, which text goes in a slot and which in the input). The runner sends what the file says, nothing more.
- Label by what the person needs, not by what the arm says today. Cover both directions, every language the product serves that the question could meet, negations, quoted or forwarded words, and near misses on each side.
- Run `pnpm eval:questions --check` until it passes before any live run. A run asks nothing until every file it picked reads and checks.
- Not supported yet: a score question (the check names it), a picture in the input (`input` and `messages` carry text alone), and an `untrusted` slot (`fill` refuses a plain string there; no question seed has one today).
