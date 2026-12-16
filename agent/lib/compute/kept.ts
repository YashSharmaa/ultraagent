/**
 * What of their own Office file survived an edit, compared by our code and not taken from the
 * model's word (decision HX122; plan 8 R06, "a workbook whose parts survive, or the loss is said").
 * Their file and the edited one are compared part by part inside the job's machine, under gVisor,
 * by a script of ours run isolated (`python3 -I`, never the job's own code): every part's sha256,
 * and a count of what each holds that an editor can drop without a word, as openpyxl drops a shape
 * or a sparkline group and python-pptx re-writes every part. Our code turns the counts into what
 * was lost, in fixed words. Nothing in their file is run or opened by a library that could run it:
 * the zips are read as zips, and the XML is counted, not parsed.
 *
 * `check_kept` hands it to the code agent and the judge; `hand_back_file` can call it for a file
 * `made_from` one of theirs, once both are on the machine.
 */
import type { SessionContext } from "eve/context";
import { z } from "zod";
import { machineWorkspace } from "@core/ports/compute";

type Sandbox = Awaited<ReturnType<SessionContext["getSandbox"]>>;

/** Every part's hash, and the counts of what each kind of file holds, inside the machine. */
const keptScript = String.raw`import hashlib, json, re, sys, zipfile
class Refused(Exception):
    pass
most_parts, most_bytes, most_text = 5000, 512 * 1024 * 1024, 64 * 1024 * 1024
def count(pattern):
    expression = re.compile(pattern)
    return lambda texts, names, folder: sum(len(expression.findall(text)) for name, text in texts.items() if name.startswith(folder))
def parts(pattern):
    expression = re.compile(pattern)
    return lambda texts, names, folder: sum(1 for name in names if expression.fullmatch(name))
kinds = {
    'xlsx': [
        ('sheets', count(r'<sheet\b'), 'xl/workbook.xml'),
        ('hidden_sheets', count(r'<sheet\b[^>]*\bstate="(?:hidden|veryHidden)"'), 'xl/workbook.xml'),
        ('defined_names', count(r'<definedName\b'), 'xl/workbook.xml'),
        ('formulas', count(r'<f[\s>/]'), 'xl/worksheets/'),
        ('charts', parts(r'xl/charts/chart\d+\.xml'), ''),
        ('pivot_tables', parts(r'xl/pivotTables/pivotTable\d+\.xml'), ''),
        ('validations', count(r'<(?:x14:)?dataValidation\b'), 'xl/worksheets/'),
        ('conditional_formats', count(r'<(?:x14:)?conditionalFormatting\b'), 'xl/worksheets/'),
        ('sparkline_groups', count(r'<x14:sparklineGroup\b'), 'xl/worksheets/'),
        ('drawn_objects', count(r'<xdr:sp\b'), 'xl/drawings/'),
        ('pictures', count(r'<xdr:pic\b'), 'xl/drawings/'),
        ('comments', count(r'<comment\b'), 'xl/comments'),
        ('threaded_comments', count(r'<threadedComment\b'), 'xl/threadedComments/'),
        ('tables', parts(r'xl/tables/table\d+\.xml'), ''),
        ('slicers', parts(r'xl/slicers/slicer\d+\.xml'), ''),
        ('timelines', parts(r'xl/timelines/timeline\d+\.xml'), ''),
        ('merged_cells', count(r'<mergeCell\b'), 'xl/worksheets/'),
        ('hyperlinks', count(r'<hyperlink\b'), 'xl/worksheets/'),
        ('protections', count(r'<(?:sheetProtection|workbookProtection)\b'), 'xl/'),
        ('form_controls', count(r'<control\b'), 'xl/worksheets/'),
        ('external_links', parts(r'xl/externalLinks/externalLink\d+\.xml'), ''),
        ('macros', parts(r'xl/vbaProject\.bin'), ''),
    ],
    'pptx': [
        ('slides', parts(r'ppt/slides/slide\d+\.xml'), ''),
        ('speaker_notes', parts(r'ppt/notesSlides/notesSlide\d+\.xml'), ''),
        ('layouts', parts(r'ppt/slideLayouts/slideLayout\d+\.xml'), ''),
        ('masters', parts(r'ppt/slideMasters/slideMaster\d+\.xml'), ''),
        ('charts', parts(r'ppt/charts/chart\d+\.xml'), ''),
        ('smartart', parts(r'ppt/diagrams/data\d+\.xml'), ''),
        ('pictures', count(r'<p:pic\b'), 'ppt/slides/'),
        ('media_files', parts(r'ppt/media/[^/]+'), ''),
        ('animations', count(r'<p:timing\b'), 'ppt/slides/'),
        ('transitions', count(r'<p:transition\b'), 'ppt/slides/'),
        ('comments', parts(r'ppt/comments/[^/]+\.xml'), ''),
        ('macros', parts(r'ppt/vbaProject\.bin'), ''),
    ],
    'docx': [
        ('paragraphs', count(r'<w:p[\s>]'), 'word/document.xml'),
        ('tables', count(r'<w:tbl>'), 'word/document.xml'),
        ('pictures', count(r'<pic:pic\b'), 'word/document.xml'),
        ('comments', count(r'<w:comment\b'), 'word/comments.xml'),
        ('tracked_changes', count(r'<w:(?:ins|del)\b'), 'word/document.xml'),
        ('footnotes', count(r'<w:footnote\b(?![^>]*w:type=)'), 'word/footnotes.xml'),
        ('endnotes', count(r'<w:endnote\b(?![^>]*w:type=)'), 'word/endnotes.xml'),
        ('headers', parts(r'word/header\d+\.xml'), ''),
        ('footers', parts(r'word/footer\d+\.xml'), ''),
        ('fields', count(r'<w:(?:fldSimple|instrText)\b'), 'word/document.xml'),
        ('bookmarks', count(r'<w:bookmarkStart\b'), 'word/document.xml'),
        ('sections', count(r'<w:sectPr\b'), 'word/document.xml'),
        ('macros', parts(r'word/vbaProject\.bin'), ''),
    ],
}
def read(path):
    try:
        archive = zipfile.ZipFile(path)
    except (zipfile.BadZipFile, OSError):
        raise Refused('unreadable')
    with archive:
        entries = [entry for entry in archive.infolist() if not entry.is_dir()]
        if len(entries) > most_parts:
            raise Refused('too_large')
        names = [entry.filename for entry in entries]
        form = 'xlsx' if any(n.startswith('xl/') for n in names) else 'pptx' if any(n.startswith('ppt/') for n in names) else 'docx' if any(n.startswith('word/') for n in names) else None
        if form is None:
            raise Refused('not_office')
        total, hashes, texts = 0, {}, {}
        for entry in entries:
            digest, size, kept = hashlib.sha256(), 0, []
            with archive.open(entry) as part:
                while True:
                    chunk = part.read(1 << 20)
                    if not chunk:
                        break
                    size += len(chunk)
                    total += len(chunk)
                    if total > most_bytes:
                        raise Refused('too_large')
                    digest.update(chunk)
                    if entry.filename.endswith(('.xml', '.rels')) and size <= most_text:
                        kept.append(chunk)
            hashes[entry.filename] = digest.hexdigest()
            if kept:
                texts[entry.filename] = b''.join(kept).decode('utf-8', 'replace')
        return form, hashes, {name: rule(texts, names, folder) for name, rule, folder in kinds[form]}
try:
    theirs_form, theirs, theirs_counts = read(sys.argv[1])
    made_form, made, made_counts = read(sys.argv[2])
    if theirs_form != made_form:
        raise Refused('not_the_same_kind')
    print(json.dumps({
        'ok': True,
        'format': made_form,
        'theirs': theirs_counts,
        'made': made_counts,
        'same': sum(1 for name in theirs if made.get(name) == theirs[name]),
        'changed': sorted(name for name in theirs if name in made and made[name] != theirs[name])[:200],
        'removed': sorted(name for name in theirs if name not in made)[:200],
        'added': sorted(name for name in made if name not in theirs)[:200],
    }))
except Refused as refused:
    print(json.dumps({'ok': False, 'why': str(refused)}))
except Exception:
    print(json.dumps({'ok': False, 'why': 'unreadable'}))
`;

/** What each kind of thing is called, one of it, in their words. */
const kindWords: ReadonlyMap<string, string> = new Map([
  ["sheets", "sheet"],
  ["hidden_sheets", "hidden sheet"],
  ["defined_names", "named range"],
  ["formulas", "formula"],
  ["charts", "chart"],
  ["pivot_tables", "pivot table"],
  ["validations", "drop-down or validation rule"],
  ["conditional_formats", "conditional format"],
  ["sparkline_groups", "sparkline group"],
  ["drawn_objects", "shape or text box"],
  ["pictures", "picture"],
  ["comments", "comment"],
  ["threaded_comments", "threaded comment"],
  ["tables", "table"],
  ["slicers", "slicer"],
  ["timelines", "timeline"],
  ["merged_cells", "merged cell range"],
  ["hyperlinks", "link"],
  ["protections", "sheet or workbook protection"],
  ["form_controls", "form control"],
  ["external_links", "link to another workbook"],
  ["macros", "macro project"],
  ["slides", "slide"],
  ["speaker_notes", "page of speaker notes"],
  ["layouts", "slide layout"],
  ["masters", "slide master"],
  ["smartart", "SmartArt graphic"],
  ["media_files", "sound, video or picture file"],
  ["animations", "slide with animations"],
  ["transitions", "slide transition"],
  ["paragraphs", "paragraph"],
  ["tracked_changes", "tracked change"],
  ["footnotes", "footnote"],
  ["endnotes", "endnote"],
  ["headers", "header"],
  ["footers", "footer"],
  ["fields", "field"],
  ["bookmarks", "bookmark"],
  ["sections", "section"],
]);

const countsSchema = z.record(z.string(), z.number().int().min(0));
const answerSchema = z.union([
  z.object({
    ok: z.literal(true),
    format: z.enum(["xlsx", "pptx", "docx"]),
    theirs: countsSchema,
    made: countsSchema,
    same: z.number().int().min(0),
    changed: z.array(z.string()),
    removed: z.array(z.string()),
    added: z.array(z.string()),
  }),
  z.object({
    ok: z.literal(false),
    why: z.enum(["unreadable", "too_large", "not_office", "not_the_same_kind"]),
  }),
]);

const refusedWords = {
  unreadable: "one of the two files could not be read as an Office file",
  too_large: "one of the two files is too large to compare",
  not_office: "these are not Word, Excel or PowerPoint files",
  not_the_same_kind: "the two files are not the same kind of file",
  failed: "the comparison could not run on this machine",
} as const;

/**
 * Parts an editor may drop with nothing of theirs lost: a workbook's calculation chain is a cache
 * Excel rebuilds when it opens the file.
 */
const rebuiltParts = /^xl\/calcChain\.xml$/u;

/** A part's name as shown: an ordinary package path, or a plain mark for anything else. */
function shownPart(name: string) {
  return /^[\w\-.[\] /]{1,200}$/u.test(name)
    ? name
    : "(a part with an unusual name)";
}

function amount(count: number, kind: string) {
  const word = kindWords.get(kind) ?? kind.replaceAll("_", " ");
  return `${String(count)} ${word}${count === 1 ? "" : "s"}`;
}

function shellQuoted(value: string) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/** What the comparison found, or why it could not run, each in our own fixed words. */
type Kept =
  | {
      readonly compared: true;
      readonly format: "xlsx" | "pptx" | "docx";
      readonly keptEverything: boolean;
      /** What their file held that the edited one does not, counted, such as "1 sparkline group". */
      readonly lost: readonly string[];
      /** Parts that differ, parts of theirs gone, and parts the edit added, by name. */
      readonly changed: readonly string[];
      readonly removed: readonly string[];
      readonly added: readonly string[];
      readonly same: number;
      /** The comparison as the job's record keeps it. */
      readonly words: string;
    }
  | { readonly compared: false; readonly why: string };

/** Their file and the edited one, compared on the machine; both must be under its workspace. */
export async function keptOf(input: {
  readonly sandbox: Sandbox;
  readonly theirs: string;
  readonly edited: string;
  readonly signal?: AbortSignal | undefined;
}): Promise<Kept> {
  const paths = [input.theirs, input.edited].map((path) =>
    input.sandbox.resolvePath(path)
  );
  if (paths.some((path) => !path.startsWith(`${machineWorkspace}/`))) {
    return {
      compared: false,
      why: "both files have to be under /workspace on this machine",
    };
  }
  const run = await input.sandbox.run({
    command: [
      "timeout 120",
      `python3 -I -c ${shellQuoted(keptScript)}`,
      ...paths.map(shellQuoted),
    ].join(" "),
    signal: input.signal,
  });
  let answer: z.infer<typeof answerSchema> | undefined;
  try {
    answer = answerSchema.safeParse(
      JSON.parse(run.stdout.trim().split("\n").at(-1) ?? "")
    ).data;
  } catch {
    answer = undefined;
  }
  if (answer === undefined || !answer.ok) {
    return { compared: false, why: refusedWords[answer?.why ?? "failed"] };
  }
  const lost = Object.entries(answer.theirs).flatMap(([kind, count]) => {
    const left = answer.made[kind] ?? 0;
    return left < count ? [amount(count - left, kind)] : [];
  });
  const removed = answer.removed
    .filter((name) => !rebuiltParts.test(name))
    .map(shownPart);
  const keptEverything = lost.length === 0 && removed.length === 0;
  const changed = answer.changed.map(shownPart);
  const added = answer.added.map(shownPart);
  return {
    compared: true,
    format: answer.format,
    keptEverything,
    lost,
    changed,
    removed,
    added,
    same: answer.same,
    words: [
      `Compared their ${answer.format} file with the edited one, part by part, by our own code: ${String(answer.same)} parts the same, ${String(changed.length)} changed, ${String(removed.length)} of theirs gone, ${String(added.length)} added.`,
      keptEverything
        ? "Nothing of theirs was lost."
        : `Lost from their file: ${[...lost, ...(removed.length > 0 ? [`the parts ${removed.join(", ")}`] : [])].join("; ")}.`,
      changed.length > 0 ? `Changed: ${changed.join(", ")}.` : undefined,
    ]
      .filter((line) => line !== undefined)
      .join("\n"),
  };
}
