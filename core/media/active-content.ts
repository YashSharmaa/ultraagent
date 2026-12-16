/**
 * What a file code made may be, to be handed back to a person (decision HX16). The document port's
 * lock, "nothing runs in a made file", holds for code-made files too, with one amendment: a
 * workbook may carry live formulas that `safe-formula.ts` proves safe, recalculated before it goes.
 *
 * A file is handed back only when every part of the answer is yes: its bytes are a format on the
 * list below, under the name it goes by; the adapter that read it in place found nothing that runs
 * or reaches out (`FileInspection.active` empty); every formula is proved safe or was theirs, word
 * for word, and holds its value; every link opens a web page or a mail; a CSV holds no cell a
 * spreadsheet would run. Anything else is refused with a code, safe for a metric, and words the
 * code can act on. Pure.
 */
import type { ConversationCapabilities } from "../ports/channel";
import type {
  ActiveContentCode,
  FileInspection,
  InspectedFormula,
} from "../ports/media";
import type { CsvRefusal, FormulaRefusal, SignedReach } from "./safe-formula";
import { csvRefusal, formulaVerdict } from "./safe-formula";
import type { SniffedMedia } from "./sniff";
import { pictureMetadataOf, sniffMedia } from "./sniff";

/** What a made file is, by its bytes and the name it goes by. */
export interface HandBackForm {
  readonly family:
    | "image"
    | "svg"
    | "pdf"
    | "office"
    | "archive"
    | "text"
    | "audio"
    | "video";
  /** The extension it goes by, which its bytes agree with. */
  readonly extension: string;
  readonly mediaType: string;
  /** Read in place before it goes: Office files, PDFs, SVGs and zips. */
  readonly inspected: boolean;
  /** A picture a channel can show as one. */
  readonly picture: boolean;
}

/** A picture's media type, and whether a chat shows it as a picture. */
interface PictureType {
  readonly mediaType: string;
  readonly picture: boolean;
}

/** A table's own entry for a key, never one from its prototype. */
function entryOf<T>(table: Readonly<Record<string, T>>, key: string) {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

const pictureTypes = {
  jpeg: { mediaType: "image/jpeg", picture: true },
  png: { mediaType: "image/png", picture: true },
  webp: { mediaType: "image/webp", picture: true },
  gif: { mediaType: "image/gif", picture: false },
  heic: { mediaType: "image/heic", picture: false },
  avif: { mediaType: "image/avif", picture: false },
  tiff: { mediaType: "image/tiff", picture: false },
} as const satisfies Readonly<Record<string, PictureType>>;

const pictureExtensions = {
  jpeg: ["jpg", "jpeg"],
  png: ["png"],
  webp: ["webp"],
  gif: ["gif"],
  heic: ["heic", "heif"],
  avif: ["avif"],
  tiff: ["tif", "tiff"],
} as const satisfies Readonly<Record<string, readonly string[]>>;

const officeTypes = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
} as const satisfies Readonly<Record<string, string>>;

/** Plain text a person opens to read: nothing in these runs when it is opened. */
const textTypes = {
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  json: "application/json",
  jsonl: "application/x-ndjson",
  geojson: "application/geo+json",
  yaml: "application/yaml",
  yml: "application/yaml",
  xml: "application/xml",
  ics: "text/calendar",
  vcf: "text/vcard",
  srt: "application/x-subrip",
  vtt: "text/vtt",
  sql: "application/sql",
  py: "text/x-python",
  r: "text/plain",
  log: "text/plain",
  tex: "application/x-tex",
  bib: "text/plain",
} as const satisfies Readonly<Record<string, string>>;

const audioTypes = {
  m4a: "audio/mp4",
  mp3: "audio/mpeg",
  ogg: "audio/ogg",
  opus: "audio/ogg",
  wav: "audio/wav",
  flac: "audio/flac",
  webm: "audio/webm",
} as const satisfies Readonly<Record<string, string>>;

const videoTypes = {
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
} as const satisfies Readonly<Record<string, string>>;

function extensionOfName(name: string) {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return undefined;
  const extension = name.slice(dot + 1).toLowerCase();
  return /^[a-z0-9]{1,8}$/u.test(extension) ? extension : undefined;
}

/**
 * What a made file is, from its bytes and its name together, or why it cannot go. Only these go:
 * a picture, a PDF, a Word, Excel or PowerPoint file, an SVG, a zip of such files, plain text,
 * audio and video. HTML never goes (a page goes through our own pages), and neither does an old
 * Office file, a macro-enabled one, a program or anything a sniff cannot name.
 */
export function handBackFormOf(
  sniffed: SniffedMedia,
  name: string
):
  | { readonly ok: true; readonly form: HandBackForm }
  | {
      readonly ok: false;
      readonly why: "format_not_allowed" | "name_mismatch";
    } {
  const extension = extensionOfName(name);
  if (extension === undefined) return { ok: false, why: "name_mismatch" };
  const form = (
    family: HandBackForm["family"],
    mediaType: string,
    inspected: boolean,
    picture = false
  ) => ({
    ok: true as const,
    form: { family, extension, mediaType, inspected, picture },
  });
  switch (sniffed.family) {
    case "image": {
      const type = entryOf<PictureType>(pictureTypes, sniffed.format);
      if (!type) return { ok: false, why: "format_not_allowed" };
      return entryOf<readonly string[]>(
        pictureExtensions,
        sniffed.format
      )?.includes(extension)
        ? form("image", type.mediaType, false, type.picture)
        : { ok: false, why: "name_mismatch" };
    }
    case "svg":
      return extension === "svg"
        ? form("svg", "image/svg+xml", true)
        : { ok: false, why: "name_mismatch" };
    case "pdf":
      return extension === "pdf"
        ? form("pdf", "application/pdf", true)
        : { ok: false, why: "name_mismatch" };
    case "zip": {
      const office = entryOf<string>(officeTypes, extension);
      if (office !== undefined) return form("office", office, true);
      return extension === "zip"
        ? form("archive", "application/zip", true)
        : { ok: false, why: "format_not_allowed" };
    }
    case "text": {
      const type = entryOf<string>(textTypes, extension);
      return type === undefined
        ? { ok: false, why: "format_not_allowed" }
        : form("text", type, false);
    }
    case "audio": {
      const type = entryOf<string>(audioTypes, extension);
      return type === undefined
        ? { ok: false, why: "name_mismatch" }
        : form("audio", type, false);
    }
    case "mp4": {
      const type =
        entryOf<string>(videoTypes, extension) ??
        (extension === "m4a" ? audioTypes.m4a : undefined);
      return type === undefined
        ? { ok: false, why: "name_mismatch" }
        : form(extension === "m4a" ? "audio" : "video", type, false);
    }
    default:
      return { ok: false, why: "format_not_allowed" };
  }
}

/**
 * Whether a made file shows as a picture where it is going (decision MCH4): every form that is a
 * picture anywhere, and a GIF on a channel that says it carries animations, where it plays inline
 * rather than arriving as a file. Elsewhere a GIF is a file, as before.
 */
export function showsAsPicture(
  form: Pick<HandBackForm, "picture" | "mediaType">,
  media: ConversationCapabilities["media"] | undefined
) {
  if (form.picture) return true;
  return (
    form.mediaType === "image/gif" &&
    media?.animation !== undefined &&
    media.animation.out !== "none"
  );
}

/** Why a made file was not handed back. A closed set, safe for a metric. */
export type HandBackRefusal =
  | "format_not_allowed"
  | "name_mismatch"
  | "too_big"
  | "empty"
  | "not_inspected"
  | "card_data"
  | "unsafe_link"
  | "csv_formula"
  | "formula_not_proved"
  | "formula_not_calculated"
  | "formula_error_value"
  | "inspection_mismatch"
  | "picture_metadata"
  | ActiveContentCode;

/** Words for the code that made the file, saying what to change. Never anything from the file. */
const refusalWords: Readonly<Record<HandBackRefusal, string>> = {
  format_not_allowed:
    "That kind of file is not handed back: send a picture, a PDF, a Word, Excel or PowerPoint file (not macro-enabled), plain text or CSV, audio, video, or a zip of those. For a web page, make a PDF of it.",
  name_mismatch:
    "The file's name does not match what its bytes are. Name it with the extension its format really has.",
  too_big:
    "That file is larger than can be sent in a chat. Make it smaller, or split it.",
  empty: "That file is empty.",
  not_inspected:
    "That kind of file cannot be checked here just now, so it was not handed back. Send a PDF or a picture of it instead.",
  card_data:
    "It holds what looks like a card number in full. Mask it to the last four digits, then hand it back.",
  unsafe_link:
    "It has a link that opens something other than a web page or an email. Take the link out, or make it an https link.",
  csv_formula:
    "A cell in that CSV would run as a formula in a spreadsheet: it starts with =, @, a tab or a line break, or with + or - and goes on to more than a number. Put an apostrophe before that cell, or hand back an xlsx. Where it says the file was read by semicolons or bars, a spreadsheet set to another locale opens it that way and a whole row can be one cell: put a text column first (a name, a date or a label) so no row starts with a sign, or hand back an xlsx.",
  formula_not_proved:
    "A formula in it is not one that can be shown to be safe. Write that cell's value instead, or use only functions over cells in the same workbook.",
  formula_not_calculated:
    "Its formulas hold no calculated values, so a phone would show empty cells. Recalculate it on the machine and save it, then hand it back.",
  formula_error_value:
    "A formula in it calculates to an error. Fix it, recalculate, then hand it back.",
  inspection_mismatch:
    "That file changed while it was being checked. Hand it back again.",
  picture_metadata:
    "That picture still carries camera or editing data (EXIF, XMP or IPTC), which can say where and when it was taken. Save it again without it (with Pillow: turn it upright with ImageOps.exif_transpose, then save without exif), then hand it back.",
  macro:
    "It carries macros or macro buttons. Save it without them (as .xlsx, .docx or .pptx).",
  activex: "It carries ActiveX controls. Save it without them.",
  ole_object:
    "It has an embedded object or program in it. Save it without embedded objects.",
  external_link:
    "It links to another workbook. Replace those cells with their values, then hand it back.",
  data_connection:
    "It has a data connection or a query that fetches from outside. Remove it and keep the values.",
  remote_reference:
    "Part of it loads from outside the file (a linked template, a picture or a file by address). Embed it or remove it.",
  field_code:
    "It has a Word field that does more than show a page number, a date or a link. Remove that field.",
  launch_action:
    "It has something that would start a program when clicked. Remove it.",
  pdf_javascript: "That PDF carries JavaScript. Make it again without scripts.",
  pdf_embedded_file:
    "That PDF has files attached inside it. Make it again without attachments.",
  pdf_xfa:
    "That PDF is an XFA form, which runs code. Flatten it or make a plain PDF.",
  pdf_media: "That PDF embeds media or 3D content. Make it again without it.",
  pdf_unsafe_link:
    "That PDF has a link or button that does more than open a page. Make it again without it.",
  script:
    "It carries a script, or is a web page. Hand back a picture or a PDF instead.",
  event_handler:
    "It has event handlers that run code. Remove them, or hand back a PNG.",
  external_resource:
    "It loads something from outside itself. Embed it or remove it, or hand back a PNG.",
  foreign_object:
    "It embeds other markup or objects. Remove them, or hand back a PNG.",
  nested_archive: "It has another archive inside it. Put the files in one zip.",
  unsafe_entry:
    "A file in that zip has a name that points outside the folder. Rename it.",
  encrypted:
    "It is protected with a password, so it could not be checked. Hand it back without one; they can add their own.",
  unreadable:
    "It could not be read all the way through, so it cannot be vouched for. Make it again.",
};

export function handBackWords(why: HandBackRefusal) {
  return refusalWords[why];
}

/** The verdict on a made file, and for a workbook, how many of its formulas went with it. */
export type HandBackVerdict =
  | {
      readonly ok: true;
      readonly formulas: number;
      readonly links: readonly string[];
    }
  | {
      readonly ok: false;
      readonly why: HandBackRefusal;
      /** Where it was, such as a cell or a function's name, for the code to fix. Never on a metric. */
      readonly detail?: string | undefined;
    };

/** A link that only opens a page or a mail, as written. Anything else runs or reaches a file. */
export function linkIsPassive(target: string) {
  const trimmed = target.trim();
  if (trimmed.startsWith("#")) return true;
  return /^(?:https?:\/\/[^\s]+|mailto:[^\s]+)$/iu.test(trimmed);
}

function formulaRefused(
  formula: InspectedFormula,
  why: FormulaRefusal,
  detail: string | undefined
): HandBackVerdict {
  return {
    ok: false,
    why: "formula_not_proved",
    detail: `${formula.where} (${why}${detail === undefined ? "" : `: ${detail}`})`,
  };
}

/**
 * Every formula in a workbook: theirs word for word, or proved safe, and each holding its value.
 * `theirs` is the formulas of the file it was made from, read the same way, so an edit to their own
 * workbook keeps what they wrote.
 */
function formulasVerdict(
  inspection: FileInspection,
  theirs: readonly string[]
): HandBackVerdict | undefined {
  const kept = new Map<string, number>();
  for (const text of theirs) kept.set(text, (kept.get(text) ?? 0) + 1);
  const names = { sheets: inspection.sheets, names: inspection.names };
  for (const formula of inspection.formulas) {
    const left = kept.get(formula.text) ?? 0;
    if (left > 0) {
      kept.set(formula.text, left - 1);
    } else {
      const verdict = formulaVerdict(formula.text, names);
      if (!verdict.safe)
        return formulaRefused(formula, verdict.why, verdict.detail);
    }
    if (formula.cached === "none") {
      return {
        ok: false,
        why: "formula_not_calculated",
        detail: formula.where,
      };
    }
    if (formula.cached === "error") {
      return { ok: false, why: "formula_error_value", detail: formula.where };
    }
  }
  return undefined;
}

/** What a signed cell holds that refused it, in words the code can act on. */
const reachWords: Readonly<Record<SignedReach, string>> = {
  call: "has a word before a bracket, as a function call does",
  pipe: "has a |, as a link to a program (DDE) does",
  outside_reference:
    "has a !, a [ or a quote then #, as a reference to another file does",
};

/**
 * Where a CSV was refused, for the code to write it another way (B2S1): by commas or tabs, the
 * cell; by semicolons or bars, which reading, whether a comma row became one cell, and what that
 * cell starts with and holds. A closed set of words, and nothing from the file.
 */
export function csvRefusalDetail(refusal: CsvRefusal) {
  const at = `row ${String(refusal.row)}, column ${String(refusal.column)}`;
  if (refusal.reading === "comma" || refusal.reading === "tab") return at;
  const how =
    refusal.reading === "semicolon"
      ? "read by semicolons, as a spreadsheet set to a decimal comma opens a CSV"
      : "read by bars";
  const where = refusal.wholeRow
    ? `row ${String(refusal.row)} is one cell`
    : `${at} is a cell`;
  const what =
    refusal.starts === "formula"
      ? "that starts with =, @, a tab or a line break"
      : `that starts with a sign and ${refusal.holds === undefined ? "goes on to more than a number" : reachWords[refusal.holds]}`;
  return `${how}, ${where} ${what}`;
}

/** A plain-text file's own check: a CSV's cells, a TSV's with tabs. */
function textVerdict(
  form: HandBackForm,
  text: string
): HandBackVerdict | undefined {
  if (form.extension !== "csv" && form.extension !== "tsv") return undefined;
  const refusal = csvRefusal(text, form.extension);
  return refusal === undefined
    ? undefined
    : { ok: false, why: "csv_formula", detail: csvRefusalDetail(refusal) };
}

/**
 * Whether a made file may be handed back. `inspection` is the adapter's reading of it in place, and
 * must be there for every form that says it is read; `text` is a text file's words.
 */
export function handBackVerdict(input: {
  readonly form: HandBackForm;
  readonly inspection?: FileInspection | undefined;
  readonly text?: string | undefined;
  readonly theirFormulas?: readonly string[] | undefined;
}): HandBackVerdict {
  const { form, inspection } = input;
  if (form.inspected) {
    if (inspection === undefined) return { ok: false, why: "not_inspected" };
    const [first] = inspection.active;
    if (first !== undefined) return { ok: false, why: first };
    const expected =
      form.family === "office"
        ? form.extension
        : form.family === "archive"
          ? "zip"
          : form.family;
    if (inspection.format !== expected)
      return { ok: false, why: "inspection_mismatch" };
    const unsafe = inspection.links.find((target) => !linkIsPassive(target));
    if (unsafe !== undefined) return { ok: false, why: "unsafe_link" };
    const formulas = formulasVerdict(inspection, input.theirFormulas ?? []);
    if (formulas !== undefined) return formulas;
    for (const entry of inspection.entries) {
      const extension = extensionOfName(entry.name);
      if (
        extension === undefined ||
        extension === "html" ||
        extension === "htm" ||
        extension === "svgz" ||
        !allowedInArchive.has(extension)
      ) {
        return { ok: false, why: "format_not_allowed", detail: entry.name };
      }
      // Its bytes are read as the file would be on its own: a program named as text, or a
      // picture that still carries its camera's data, is refused with its name (finding 295).
      if (entry.head !== undefined) {
        const sniffed = sniffMedia(entry.head);
        const formed = handBackFormOf(sniffed, entry.name);
        if (!formed.ok)
          return { ok: false, why: formed.why, detail: entry.name };
        if (
          sniffed.family === "image" &&
          pictureMetadataOf(entry.head, sniffed.format).length > 0
        ) {
          return { ok: false, why: "picture_metadata", detail: entry.name };
        }
      }
    }
    return {
      ok: true,
      formulas: inspection.formulas.length,
      links: inspection.links,
    };
  }
  if (form.family === "text" && input.text !== undefined) {
    const text = textVerdict(form, input.text);
    if (text !== undefined) return text;
  }
  return { ok: true, formulas: 0, links: [] };
}

/**
 * What a zip handed back may hold: the formats a file may be on its own, less a CSV or a TSV, whose
 * cells are only checked when it goes on its own.
 */
const allowedInArchive: ReadonlySet<string> = new Set([
  ...Object.values(pictureExtensions).flat(),
  "svg",
  "pdf",
  ...Object.keys(officeTypes),
  ...Object.keys(textTypes).filter(
    (extension) => extension !== "csv" && extension !== "tsv"
  ),
  ...Object.keys(audioTypes),
  ...Object.keys(videoTypes),
]);
