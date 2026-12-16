/**
 * Search across a person's files, inside their job's machine (decision HX169): their names, and the
 * words inside CSV and text files, PDFs, Word, Excel, PowerPoint, OpenDocument and Numbers files.
 * Our code brings each file into the machine's cache, which no project copy holds, and a script of
 * ours reads it there with the image's own libraries (pypdfium2, openpyxl, python-docx,
 * python-pptx, numbers-parser), so no file is ever opened in the app's process. What it finds goes
 * to the code agent only, every card number taken out first; the main agent's `workspace_files`
 * sees names, kinds, sizes and dates, never a word from inside.
 *
 * Extracted text is cached by the file's hash beside it, so a second search is a read.
 */
import { createHash } from "node:crypto";
import { z } from "zod";

/** The machine's own cache: `.cache` is never part of a project copy (HX60). */
export const searchFolder = "/workspace/.cache/workspace-search";

export const searchLimits = {
  /** The most files one search brings in, and the most bytes all together. */
  maxFiles: 40,
  maxBytes: 256 * 1024 * 1024,
  /** Lines of each match a reply carries, and how many matches per file. */
  snippetChars: 160,
  matchesPerFile: 3,
  maxSeconds: 180,
} as const;

const searchSource = String.raw`
import csv, hashlib, io, json, os, re, sys, zipfile

FOLDER = ${JSON.stringify(searchFolder)}
SNIPPET = ${String(searchLimits.snippetChars)}
PER_FILE = ${String(searchLimits.matchesPerFile)}
request = json.loads(sys.stdin.read())
needle = request["query"]
pattern = re.compile(re.escape(needle), re.IGNORECASE)


def xml_text(data):
    return re.sub(r"<[^>]+>", " ", data.decode("utf-8", "ignore"))


def read_text(path, extension):
    with open(path, "rb") as handle:
        data = handle.read()
    if extension in ("csv", "tsv", "txt", "md", "json", "html", "xml"):
        return data.decode("utf-8", "ignore")
    if extension == "pdf":
        import pypdfium2
        pdf = pypdfium2.PdfDocument(data)
        try:
            return "\n".join(pdf[index].get_textpage().get_text_range() for index in range(len(pdf)))
        finally:
            pdf.close()
    if extension in ("xlsx", "xlsm"):
        import openpyxl
        book = openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=True)
        lines = []
        for sheet in book.worksheets:
            for row in sheet.iter_rows(values_only=True):
                cells = [str(value) for value in row if value is not None]
                if cells:
                    lines.append(sheet.title + ": " + " | ".join(cells))
        return "\n".join(lines)
    if extension == "docx":
        import docx
        document = docx.Document(io.BytesIO(data))
        lines = [paragraph.text for paragraph in document.paragraphs]
        for table in document.tables:
            for row in table.rows:
                lines.append(" | ".join(cell.text for cell in row.cells))
        return "\n".join(lines)
    if extension == "pptx":
        import pptx
        deck = pptx.Presentation(io.BytesIO(data))
        lines = []
        for number, slide in enumerate(deck.slides, start=1):
            for shape in slide.shapes:
                if shape.has_text_frame:
                    lines.append("slide " + str(number) + ": " + shape.text_frame.text)
        return "\n".join(lines)
    if extension in ("odt", "ods", "odp"):
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            return xml_text(archive.read("content.xml"))
    if extension == "numbers":
        import numbers_parser
        document = numbers_parser.Document(path)
        lines = []
        for sheet in document.sheets:
            for table in sheet.tables:
                for row in table.rows(values_only=True):
                    cells = [str(value) for value in row if value is not None]
                    if cells:
                        lines.append(" | ".join(cells))
        return "\n".join(lines)
    return ""


def cached_text(path, extension):
    digest = hashlib.sha256(open(path, "rb").read()).hexdigest()
    cache = os.path.join(FOLDER, "text", digest + ".txt")
    if os.path.exists(cache):
        with open(cache, encoding="utf-8") as handle:
            return handle.read()
    try:
        text = read_text(path, extension)
    except Exception:
        text = None
    if text is None:
        return None
    os.makedirs(os.path.dirname(cache), exist_ok=True)
    with open(cache, "w", encoding="utf-8") as handle:
        handle.write(text)
    return text


found = []
for item in request["files"]:
    entry = {"ref": item["ref"], "name_match": bool(pattern.search(item["name"])), "matches": 0, "snippets": []}
    text = cached_text(item["path"], item["extension"])
    if text is None:
        entry["unreadable"] = True
    else:
        for match in pattern.finditer(text):
            entry["matches"] += 1
            if len(entry["snippets"]) < PER_FILE:
                start = max(0, match.start() - SNIPPET // 2)
                entry["snippets"].append(" ".join(text[start:start + SNIPPET].split()))
    found.append(entry)
print(json.dumps({"files": found}))
`;

/** The script, by a name that changes when it does. */
export const searchScript = {
  path: `/tmp/oi-search/search-${createHash("sha256").update(searchSource).digest("hex").slice(0, 12)}.py`,
  source: searchSource,
};

/** What the search reads of each file: where it is in the machine, and how to read it. */
export interface SearchTarget {
  readonly ref: string;
  readonly name: string;
  readonly path: string;
  readonly extension: string;
}

/** The kinds whose words a search reads; anything else is matched by its name alone. */
const readableExtensions = new Set([
  "csv",
  "tsv",
  "txt",
  "md",
  "json",
  "html",
  "xml",
  "pdf",
  "xlsx",
  "xlsm",
  "docx",
  "pptx",
  "odt",
  "ods",
  "odp",
  "numbers",
]);

export function isSearchable(extension: string) {
  return readableExtensions.has(extension.toLowerCase());
}

export function searchCommand() {
  return `[ -f ${searchScript.path} ] || exit 97; exec python3 -I ${searchScript.path}`;
}

export function searchRequest(query: string, files: readonly SearchTarget[]) {
  return new TextEncoder().encode(JSON.stringify({ query, files }));
}

const searchReplySchema = z.object({
  files: z.array(
    z.object({
      ref: z.string(),
      name_match: z.boolean(),
      matches: z.number().int().nonnegative(),
      snippets: z.array(z.string()),
      unreadable: z.boolean().optional(),
    })
  ),
});
export type SearchReply = z.infer<typeof searchReplySchema>;

export function readSearchReply(stdout: string): SearchReply | undefined {
  const line = stdout.trim().split("\n").at(-1) ?? "";
  try {
    return searchReplySchema.safeParse(JSON.parse(line)).data;
  } catch {
    return undefined;
  }
}
