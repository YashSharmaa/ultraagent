/**
 * Whether their own words ask for a job's result as a file, and as which kind (decision CMD7): a
 * PDF, a Word document, a spreadsheet or a slide deck, read on the decision layer from their message
 * alone, in any language. "compare the prices in this pdf with Freshsales" names a PDF to read and
 * asks for none. Only words that name a file's form are asked about at all (`fileFormNamed`, a
 * pre-filter that never decides), and only a clear choice at the seed's line is a reading. It only
 * shapes how the result goes, never whether anything is done. Pure: the caller asks, and reads the
 * answers back here.
 */
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { ChannelId, ControlPlane } from "../control-plane/types";
import type { Ctl } from "../ports/common";
import type { DecideAnswer, LlmPort } from "../ports/llm";
import { chanceOfChosen } from "../turn/chance";
import { asksForAFile } from "../pages/research";
import { fillName } from "../turn/entry";

const formArtifact = "question/result.file-form";
const formId = "result_file_form";

/** The forms a result may be asked in, as the reading names them. */
const forms = ["pdf", "word", "sheet", "deck", "none"] as const;
export type ResultFileForm = (typeof forms)[number];
/** A file's form their own words asked the result in. */
export type AskedFileForm = Exclude<ResultFileForm, "none">;

/**
 * Whether their words name a file's form at all, so the reading is asked (CMD7): the names of the
 * forms our own code reads (`asksForAFile`), and "Word" alone, as it is written in most languages
 * ("documento de Word"). It never decides: a match is only asked about.
 */
export function fileFormNamed(words: string) {
  return asksForAFile(words) || /\bword\b/iu.test(words);
}

/** The one reading: their message beside the question, and how its answer is read. */
function fileFormReading(
  prompts: RegistryView,
  input: { readonly message: string; readonly channel?: ChannelId | undefined }
) {
  const questions = [asDecideQuestion(prompts.question(formArtifact))];
  const request = {
    route: "triage" as const,
    family: "message" as const,
    channel: input.channel,
    input: [
      {
        role: "user" as const,
        content: [
          {
            type: "text" as const,
            text: JSON.stringify({ message: input.message.slice(0, 3000) }),
          },
        ],
      },
    ],
    questions,
    oneJudgment: questions,
    promptCacheKey: prompts.cacheKeyOf("result-file-form-v2", [formArtifact]),
  };
  /** The form chosen at the seed's line, or none: a doubt is no reading. */
  const read = (
    answers: readonly DecideAnswer[]
  ): ResultFileForm | undefined => {
    const chosen = answers.find(({ id }) => id === formId);
    const chance = chanceOfChosen(chosen);
    const form = forms.find((each) => each === chosen?.value);
    return form !== undefined &&
      chance !== undefined &&
      chance >= prompts.line(formArtifact, "formFrom")
      ? form
      : undefined;
  };
  return { request, read };
}

/**
 * The form their own message asks the result in, on the decision layer (CMD7): its clear choice,
 * "none" included, or undefined where it is unsure. A failed call throws, for the caller to read
 * as no reading.
 */
export async function askedFileForm(
  llm: Pick<LlmPort, "decide">,
  ctl: Ctl,
  prompts: RegistryView,
  input: { readonly message: string; readonly channel?: ChannelId | undefined }
): Promise<ResultFileForm | undefined> {
  const reading = fileFormReading(prompts, input);
  const result = await llm.decide(reading.request, ctl);
  return reading.read(result.answers);
}

/**
 * The one true line for a file their own words asked the result in that does not go (CMD4, CMD7):
 * a PDF or a Word file that could not be made, or a spreadsheet or a deck, never made of a job's
 * findings, on the page where one went or here.
 */
export function askedFileLine(
  plane: ControlPlane,
  form: AskedFileForm,
  onPage: boolean
) {
  const { files } = plane.copy;
  const made = form === "pdf" || form === "word";
  const line = made
    ? onPage
      ? files.askedFileNotMade
      : files.askedFileNotMadeHere
    : onPage
      ? files.askedFormNotMade
      : files.askedFormNotMadeHere;
  const name = {
    pdf: files.askedFilePdf,
    word: files.askedFileDocx,
    sheet: files.askedFileSheet,
    deck: files.askedFileDeck,
  }[form];
  return fillName(plane, line).replaceAll("{{format}}", name);
}
