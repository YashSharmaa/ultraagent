# Dependency compatibility patches

Eve is pinned to the published `1.0.0-rc.8` release (decision HX13), with
`@workflow/world-postgres` 5.3.0 (decision DEP1). 5.1.1 was the first that turns on by default
the atomic start hooks eve needs to start a session, and eve asks for 5.1.1 or later.
5.3.0 adds migrations 0030 and 0031: run `pnpm exec bootstrap` on every database the upgraded
server uses, before it starts there.

## `eve@1.0.0-rc.8.patch`: types (registry batch 7b, decision PRG230)

Every place eve hands a model words (a session's or a hook's message, its context, history and
structured answer, an answer's words, a tool's, a skill's, an agent's, a memory's, an MCP
connection's and a schedule's words, instructions) is declared to take an opaque brand
(`EveModelWords`, `EveModelMessage`, `EveModelSchema`, `EveModelFile`, `EveHistoryMessage`) that
only the registry's door makes (`agent/lib/registry/eve-words.ts` and, for what a workflow's body
may call, `agent/lib/registry/eve-brands.ts`). So words written in code where a model reads them do
not compile, by any road: a helper typed more loosely than eve cannot take eve's real handle either.
`parseAnswer` and `parseAnswers` keep an answer's words as plain text, so their result is no answer
`respond` takes. At run time a brand is the same string, schema or file as before: the type part touches `.d.ts`
files alone; the two lines of eve's code that run are the BLD1 section below.

Since the fix round's cold check (decision PRG265), every place a handle of eve's hands a model
words (a session's `send` and `respond`, a route's `create`, `send` and `respond`, a cross-channel
target's `send`, a hook's `continue`, a workflow agent's `send`) is a member that no code can call
(`EveSink`), and its signature stands in an interface beside the handle (`EveSessionSinks`,
`EveSourceSinks`, `EveTargetSinks`, `EveContinueSinks`, `EveAgentSinks`, exported from
`eve/channels`), which only the registry's door reaches, by one reviewed cast a handle. TypeScript
compares a method's parameters in both directions by the declaration of the type a value is handed
to, not by eve's, so while a sink can be called, a view of the handle one type wider can always take
eve's real handle; a sink nothing can call is taken by no view. A file part's name and type are the
door's words too.

Since batch 7b's cold checks (decisions PRG256 and PRG260) it also types each message a memory
recalls (`MemoryRecallMessage.content`, which eve hands the model as a message of its own on every
turn), eve's own approval judge (`auto`'s instructions and criteria), its decision model (`decide`'s
state and each question's instructions) and an OpenAPI connection's description and document. None
of the last three is used, and `local-registry/no-unregistered-model-text` refuses each at its
import.

Since the convergence cold check (decision PRG285) it also puts a definer's brand on what every one
of eve's definers makes (`EveDefined`, a class with a private field, at the end of the brands'
block and exported from `eve/channels`): `defineTool`'s five overloads, `defineDynamic`'s sentinel,
`disableTool`'s, the three kinds of definition `defineWorkflowTool` makes (eve's own `askQuestion`
among them), `defineInstructions`, `defineSkill`, `defineMemory` and `defineAgent`, and eve's own
`glob`, `writeFile` and `editFile`. eve reads a definition from a module's default export by its
shape, and a spread of a definition, or an object written in its place, drops the brand, so
`tests/registry/definition-modules.generated.ts` (which `pnpm registry:build` writes) refuses such a
default by type. The type part is 30 files; with BLD1's two, the patch is 32.

## Since decision BLD1: one line of eve's code that runs, in each of two files

`eve build`'s sandbox prewarm (`dist/src/execution/sandbox/prewarm.js`) asks the module-map loader
(`dist/src/internal/authored-module-map-loader.js`) for `sharedModuleGraph`, and only then does the
loader build ONE code-split graph of the app's own modules with eve's own
`createAuthoredModuleGraph` (what eve's compiler already uses) and hand it to each binding, instead
of bundling the whole tree once per module (236 bundles, 584 s of a 624 s build on a laptop, about
30 minutes on a small server). Every other caller loads as published (`eve dev`'s prewarm asks too, but
reads its materialized module map first), and a graph that fails to build falls back to the
per-module bundle. `tests/registry/eve-patch-installed.test.ts` holds each of the
two lines to eve's published line with exactly the listed replacements. **An eve upgrade redoes it**:
check whether the new prewarm hands its loader a graph itself (then drop these two hunks), else make
the same change, run `eve build --profile` and compare `sandbox.prewarm` and the code agent's
prepared artifact before and after.

- The lockfile names the patch by its hash, and the Dockerfile copies `patches/` before each of its
  installs; `tests/registry/eve-patch-installed.test.ts` holds both, and that the patch changes
  exactly its listed declaration lines.
- `tests/registry/eve-sink-types.test.ts` holds each patched line, and batch 7's cold-check probes,
  to a `@ts-expect-error`: a brand that has quietly become `any` leaves them unused, which
  `skipLibCheck` would otherwise hide.
- **Every eve upgrade redoes the patch** (`pnpm patch eve@<version>`, the same lines by their
  declarations, `pnpm patch-commit`), then a sweep of eve's declarations for any new parameter whose
  words a model reads and any new definer whose result needs the brand, and the type test's line
  numbers. An install that changes the patch's hash runs online: pnpm's supply-chain check reads the
  registry's metadata, and an offline install stops before it patches (2026-11-28).

The last patch before this one added `replyToMessageId` to the Linq adapter Eve bundles, and
nothing here uses that adapter, because iMessage is `adapters/channel/linq-imessage` on Linq's own
SDK. An earlier `task_cancel` hunk went when Eve 1.0 began to provide `eve__task_cancel` itself for
agents with task tools, including the resumable `run_browser` tool.

Stripe Link purchases are disabled on this branch. No published
`@stripe/link-integrations-eve` release is built for Eve 1.0 (0.3.8 was built
with 0.79.0), and Eve 1.0 refuses to load extensions built with 0.83 or
earlier. To re-enable it, wait for a `@stripe/link-integrations-eve` release built for Eve 1.0,
then add the extension back in `agent/`.
