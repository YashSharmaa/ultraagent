/**
 * What recipes and their runs say, in the wave 3d voice: sentence case, short and warm (WV1). These
 * are the defaults, as `core/automations/copy.ts` keeps an automation's. `{{name}}` in a recipe's
 * words is the recipe's own name, never the product's. The read-back is what a yes to keeping one
 * is a yes to, so each line says a fact about the recipe and nothing else (S-ACT-2).
 */
import { z } from "zod";

const copyText = z.string().min(1);

const recipeCopySchema = z.strictObject({
  // The read-back a yes to keeping it covers --------------------------------------------------
  readBackHead: copyText.default(
    "Keep “{{name}}” for you? Each time it runs, it:"
  ),
  readBackReads: copyText.default("• reads {{what}}"),
  readBackNothingIn: copyText.default("• reads nothing of yours"),
  readBackRuns: copyText.default(
    "• runs its saved {{runtime}} code in a sealed machine, offline, with nothing of yours leaving it"
  ),
  readBackMakes: copyText.default("• makes {{what}} for you"),
  readBackPage: copyText.default("• updates your page “{{title}}”"),
  readBackTells: copyText.default("• tells you {{what}}"),
  readBackNever: copyText.default(
    "• never sends, pays, posts or changes anything anywhere"
  ),
  readBackTime: copyText.default("• stops after {{seconds}} seconds"),
  inputNewest: copyText.default(
    "the newest {{types}} file you send here ({{label}})"
  ),
  inputSame: copyText.default("the file it was made on ({{label}})"),
  inputConnector: copyText.default(
    "{{label}} from your connected account, read only"
  ),
  // A run's lines, in code's words from its figures ---------------------------------------------
  ran: copyText.default("{{name}}: {{figures}}"),
  ranNoFigures: copyText.default("{{name}} ran."),
  ranMade: copyText.default("{{name}}: here's what it made."),
  failed: copyText.default("{{name}} couldn't run this time: {{why}}."),
  failedPause: copyText.default(
    "{{name}} couldn't run {{count}} times in a row, so I've paused it. Ask me to look at it, or say resume."
  ),
  started: copyText.default(
    "Running {{name}} now. I'll send what it makes here."
  ),
  // Why a run did not finish, in their words, from a closed list --------------------------------
  whyRunnerUnavailable: copyText.default(
    "the machine it runs on isn't free right now"
  ),
  whyInputMissing: copyText.default(
    "there's no file of that kind from you yet"
  ),
  whyInputRefused: copyText.default(
    "the file it reads wasn't one I could pass on"
  ),
  whyTimeout: copyText.default("it ran out of time"),
  whyExitNonzero: copyText.default("its code stopped with an error"),
  whyNoResults: copyText.default("it didn't write its results"),
  whyBadResults: copyText.default("its results weren't readable"),
  whyFigureMissing: copyText.default("a figure it should tell you was missing"),
  whyMadeMissing: copyText.default("a file it should make wasn't there"),
  whyMadeRefused: copyText.default("a file it made wasn't safe to send"),
  // A CSV refused by the formula check (B2S1): `{{file}}` is the file's title from the recipe their yes saw.
  whyMadeCsvRefused: copyText.default(
    "its file “{{file}}” has a cell a spreadsheet could run as a formula, so I didn't send it"
  ),
  whyPageRefused: copyText.default("its page wasn't one I could put up"),
  whyUnexpected: copyText.default("something went wrong on our side"),
});
export type RecipeCopy = z.infer<typeof recipeCopySchema>;

/** The defaults, filled. A market's own copy can replace them through config. */
export function recipeWords(): RecipeCopy {
  return recipeCopySchema.parse({});
}
