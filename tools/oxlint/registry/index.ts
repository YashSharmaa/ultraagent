import { definePlugin } from "@oxlint/plugins";

import { definitionModulesRule } from "./rules/definition-modules.ts";
import { framedSourcesRule } from "./rules/framed-sources.ts";
import { noAsIsRule } from "./rules/no-as-is.ts";
import { noBrandForgeryRule } from "./rules/no-brand-forgery.ts";
import { noLooseCallRule } from "./rules/no-loose-call.ts";
import { noRegisteredTextMintRule } from "./rules/no-registered-text-mint.ts";
import { noTypeEscapeRule } from "./rules/no-type-escape.ts";
import { noUnregisteredModelTextRule } from "./rules/no-unregistered-model-text.ts";
import { noUnregisteredQuestionRule } from "./rules/no-unregistered-question.ts";
import { noUnlistedModelSinkRule } from "./rules/no-unlisted-model-sink.ts";
import { noWrittenAdapterWordsRule } from "./rules/no-written-adapter-words.ts";
import { noWrittenSessionMessageRule } from "./rules/no-written-session-message.ts";
import { noWrittenSystemMessageRule } from "./rules/no-written-system-message.ts";
import { noWrittenSlotTextRule } from "./rules/no-written-slot-text.ts";
import { noWrittenTrustedSlotRule } from "./rules/no-written-trusted-slot.ts";
import { noWrittenTurnNoteRule } from "./rules/no-written-turn-note.ts";
import { tableWritersRule } from "./rules/table-writers.ts";

/**
 * The prompt registry's lint (design 5.2, decision PRG18): model-facing words defined outside the
 * registry, and every way round `RegisteredText`. Every rule here is an error in the root
 * `.oxlintrc.jsonc` (`pnpm lint:app`) and in `tools/oxlint/registry/oxlintrc.jsonc`
 * (`pnpm lint:registry`), so either fails on one: `no-unregistered-model-text`, eve's definitions
 * and a `complete()` tool written in code, since the registry release flipped it from a warning
 * (PRG197, PRG211) and read every road to a definition (PRG214); `no-unregistered-question`, a
 * quick question worded in code, since batch 1 ended (decision PRG83); `no-registered-text-mint`,
 * registered text or a snapshot made outside the registry (PRG85); `no-written-system-message`, a
 * system message written in code, since batch 2 (PRG46); `no-written-trusted-slot`, words written
 * in code into a seed's trusted slot (PRG96); `no-written-turn-note`, a turn's note written in
 * code, since batch 5 (PRG155); `no-written-slot-text`, slot text made outside its named source or
 * from written words (PRG101, PRG162); and `no-written-adapter-words`, words a model reads written
 * in an adapter's, a port's or the composition's code, since batch 6's cold check (PRG200); and
 * `no-written-session-message`, words written in code in a message sent into a running session (a
 * hook's continuation, a schedule's or a tool's send), since batch 7 (PRG221); and since batch 7b,
 * `framed-sources`, framed words made outside the places their kind of words come in (PRG237),
 * `no-type-escape`, TypeScript's unsound features closed by name in code that ships (PRG247), and
 * `no-unlisted-model-sink`, the model's sinks no type reaches yet held to lists that only shrink
 * (PRG248); and since its cold check, `no-brand-forgery`, the roads to one of eve's brands with no
 * cast (a looser view in method syntax, a type predicate, a widened brand, a brand as a call's type
 * argument; PRG257); and since its fixes' cold check, `table-writers`, a table that keeps words a
 * model reads written outside its store (`tableWriters`). `tests/registry/lint-config.test.ts`
 * holds both configurations to it.
 */
const plugin = definePlugin({
  meta: {
    name: "local-registry",
  },
  rules: {
    "no-unregistered-model-text": noUnregisteredModelTextRule,
    "no-written-system-message": noWrittenSystemMessageRule,
    "no-unregistered-question": noUnregisteredQuestionRule,
    "no-registered-text-mint": noRegisteredTextMintRule,
    "no-written-trusted-slot": noWrittenTrustedSlotRule,
    "no-written-turn-note": noWrittenTurnNoteRule,
    "no-written-slot-text": noWrittenSlotTextRule,
    "no-written-adapter-words": noWrittenAdapterWordsRule,
    "no-written-session-message": noWrittenSessionMessageRule,
    "framed-sources": framedSourcesRule,
    "no-type-escape": noTypeEscapeRule,
    "no-unlisted-model-sink": noUnlistedModelSinkRule,
    "no-brand-forgery": noBrandForgeryRule,
    "table-writers": tableWritersRule,
    "no-loose-call": noLooseCallRule,
    "no-as-is": noAsIsRule,
    "definition-modules": definitionModulesRule,
  },
});

export default plugin;
