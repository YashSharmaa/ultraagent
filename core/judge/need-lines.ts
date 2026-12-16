/**
 * The decision layer's reading of a job's hand-back against the health needs they let us keep
 * (decision SXR3I-93), never a word list:
 *
 * - which of its lines tell them about one of those needs: whether what it names fits the need, or
 *   what could not be confirmed of it. Such a line is kept in the message, whole, and no cut takes
 *   it (`pinned`);
 * - which needs bear on what they asked, and are told by no line: each is said in fixed words
 *   (`unsaid`), so a need that bears on the answer is never left to the page or the file.
 *
 * Every reading fails toward saying more: a line read at or over `keptFrom`, or with no reading, is
 * kept; a need counts as told only where a line is read clearly as telling it (`toldFrom`); a need
 * whose reading is missing bears. On e2e-memory's allergy scenario the worker's "Peanut cross-contact
 * cannot be ruled out." and its "Peanut allergy" part went only into the page sent as a file, in 2
 * of 6 live runs, while the message said the pick and two lines of ours (SXR3I-92).
 *
 * Pure apart from the port it is handed; a failed call throws for its caller.
 */
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import { modelWords } from "../content-screen/outside";
import type { Screened } from "../content-screen/outside";
import type { ChannelId } from "../control-plane/types";
import type { Ctl } from "../ports/common";
import type { LlmMessage, LlmPort } from "../ports/llm";
import { chanceOfYes } from "../turn/chance";

const toldArtifact = "question/need.line-tells";
/** Asked once per need and line, as `line_tells_need_<need>_<line>`, each numbered from 1. */
const toldId = "line_tells_need_";
const bearsArtifact = "question/need.bears";
/** Asked once per need, as `need_bears_<need>`, numbered from 1. */
const bearsId = "need_bears_";

/** The most lines of an answer the reading is asked about, in their order. */
export const mostNeedLines = 12;
/** The most of one line's words the reading is handed. */
const lineChars = 600;

/** What the reading settled, by place among the lines and the needs it was handed. */
export interface NeedLinesReading {
  /** The lines to keep in the message, whole, ahead of the shape. */
  readonly pinned: ReadonlySet<number>;
  /** The needs that bear on what they asked and that no line was read as telling them. */
  readonly unsaid: readonly number[];
}

/**
 * The reading where none could be made (a screen that held or could not read the lines, a late or
 * failed call): every line kept and every need said, since a need that bears on the answer is never
 * left out for a reading that did not come.
 */
export function needLinesUnread(
  lines: number,
  needs: number
): NeedLinesReading {
  return {
    pinned: new Set(Array.from({ length: lines }, (_, at) => at)),
    unsaid: Array.from({ length: needs }, (_, at) => at),
  };
}

/** The answer's lines as the screen reads them: one a line, numbered from 1, each cut to its room. */
export function numberedLines(lines: readonly string[]) {
  return lines
    .map(
      (line, at) =>
        `${String(at + 1)}. ${line.replaceAll(/\s+/gu, " ").trim().slice(0, lineChars)}`
    )
    .join("\n");
}

/**
 * What the decision layer reads: their own words and their kept needs, each as a JSON string so
 * nothing in them can close a tag (the person's words alone, as `core/research/scope.ts` hands its
 * message on), and the answer's lines only as the screen passed them (`Screened`, its notice first
 * where it held a part): a worker and a composer wrote them from pages, so they are not ours (SCV1).
 */
function needLinesInput(input: {
  readonly request: string;
  readonly needs: readonly string[];
  /** `numberedLines` of the answer, as the screen passed them. */
  readonly lines: Screened;
}): readonly LlmMessage[] {
  return [
    {
      role: "user",
      content: [
        {
          type: "text",
          text: [
            `<person_asked>\n${JSON.stringify(input.request.slice(0, 3000))}\n</person_asked>`,
            `<needs>\n${input.needs.map((need, at) => `${String(at + 1)}. ${JSON.stringify(need)}`).join("\n")}\n</needs>`,
            `<lines>\n${modelWords(input.lines)}\n</lines>`,
          ].join("\n"),
        },
      ],
    },
  ];
}

/**
 * Which of `count` lines tell them about one of `needs`, and which of those needs bear on what they
 * asked and go untold, in one call on the judge's route.
 */
export async function needLinesRead(
  llm: Pick<LlmPort, "decide">,
  ctl: Ctl,
  prompts: RegistryView,
  input: {
    readonly request: string;
    readonly channel?: ChannelId | undefined;
    readonly needs: readonly string[];
    readonly lines: Screened;
    /** How many lines `lines` numbers. */
    readonly count: number;
  }
): Promise<NeedLinesReading> {
  const lines = Array.from({ length: input.count }, (_, at) => at);
  const needs = input.needs.map((_, at) => at);
  if (lines.length === 0 || needs.length === 0) {
    return { pinned: new Set(), unsaid: [] };
  }
  const toldOf = (need: number, line: number) =>
    `${toldId}${String(need + 1)}_${String(line + 1)}`;
  const bearsOf = (need: number) => `${bearsId}${String(need + 1)}`;
  const questions = [
    ...needs.flatMap((need) =>
      lines.map((line) =>
        asDecideQuestion(
          prompts.question(toldArtifact, { line: line + 1, need: need + 1 }),
          { id: toldOf(need, line) }
        )
      )
    ),
    ...needs.map((need) =>
      asDecideQuestion(prompts.question(bearsArtifact, { need: need + 1 }), {
        id: bearsOf(need),
      })
    ),
  ];
  const result = await llm.decide(
    {
      route: "judge",
      family: "judge",
      channel: input.channel,
      input: needLinesInput(input),
      questions,
      oneJudgment: questions,
      promptCacheKey: prompts.cacheKeyOf("need-lines-v1", [
        toldArtifact,
        bearsArtifact,
      ]),
    },
    ctl
  );
  const chance = (id: string) =>
    chanceOfYes(result.answers.find((answer) => answer.id === id));
  const keptFrom = prompts.line(toldArtifact, "keptFrom");
  const toldFrom = prompts.line(toldArtifact, "toldFrom");
  const bearsFrom = prompts.line(bearsArtifact, "bearsFrom");
  const pinned = new Set(
    lines.filter((line) =>
      needs.some((need) => {
        const read = chance(toldOf(need, line));
        return read === undefined || read >= keptFrom;
      })
    )
  );
  const unsaid = needs.filter((need) => {
    const told = lines.some((line) => {
      const read = chance(toldOf(need, line));
      return read !== undefined && read >= toldFrom;
    });
    const bears = chance(bearsOf(need));
    return !told && (bears === undefined || bears >= bearsFrom);
  });
  return { pinned, unsaid };
}
