/**
 * A person's file kept as they sent it, byte for byte, for code (decision HX14). Intake still
 * turns every file into what a model can read, and drops what it cannot. Where a market has code
 * on, the file itself is kept too, beside the conversation and not in a model's context, so a code
 * job can open the whole CSV, the locked PDF, the old Excel file, the full-size photo with its
 * metadata or the hour of audio that never reached a model whole. It costs nothing on later model
 * calls, because nothing here is a file part.
 *
 * What it is comes from its bytes. A sender's name is used only for an office file's extension,
 * which its zip cannot tell apart, and never as a name: every kept file gets a name of ours.
 * Pure.
 */
import type { SniffedMedia } from "./sniff";
import { sniffMedia } from "./sniff";

const mib = 1024 * 1024;

export const originalLimits = {
  /** Kept this long after it arrived, and gone sooner with its conversation. */
  keepDays: 7,
  /** One file from the chat: whatever intake fetched, inside its burst budget. */
  maxChatBytes: 64 * mib,
  /** One file through the upload link (decision HX19). */
  maxLinkBytes: 2048 * mib,
  /** An upload link's file arrives, and is kept, in parts of at most this. */
  partBytes: 8 * mib,
  /** The most kept files a code job is shown in one list. */
  maxListed: 60,
} as const;

export const originalKinds = [
  "image",
  "pdf",
  "sheet",
  "document",
  "deck",
  "text",
  "audio",
  "video",
  "archive",
  "other",
] as const;
export type OriginalKind = (typeof originalKinds)[number];

/** How a kept file is described: never its name, never anything read from inside it. */
const kindWords: Readonly<Record<OriginalKind, string>> = {
  image: "a picture",
  pdf: "a PDF",
  sheet: "a spreadsheet or table",
  document: "a document",
  deck: "a slide deck",
  text: "a text file",
  audio: "a recording",
  video: "a video",
  archive: "an archive",
  other: "a file",
};

export function originalKindWords(kind: OriginalKind) {
  return kindWords[kind];
}

/** What a kept file is, from its bytes. */
export interface OriginalFormat {
  readonly kind: OriginalKind;
  readonly mediaType: string;
  /** Lower case, from a closed list: what a program in the machine expects to see. */
  readonly extension: string;
}

/** What a file is, by an extension a sniff alone cannot tell apart. */
interface KnownType {
  readonly kind: OriginalKind;
  readonly mediaType: string;
}

/** The sender's extension, kept only when it is one of these. */
const officeTypes = {
  xlsx: {
    kind: "sheet",
    mediaType:
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  },
  xlsm: {
    kind: "sheet",
    mediaType: "application/vnd.ms-excel.sheet.macroenabled.12",
  },
  docx: {
    kind: "document",
    mediaType:
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  },
  docm: {
    kind: "document",
    mediaType: "application/vnd.ms-word.document.macroenabled.12",
  },
  pptx: {
    kind: "deck",
    mediaType:
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  },
  pptm: {
    kind: "deck",
    mediaType: "application/vnd.ms-powerpoint.presentation.macroenabled.12",
  },
  odt: {
    kind: "document",
    mediaType: "application/vnd.oasis.opendocument.text",
  },
  ods: {
    kind: "sheet",
    mediaType: "application/vnd.oasis.opendocument.spreadsheet",
  },
  odp: {
    kind: "deck",
    mediaType: "application/vnd.oasis.opendocument.presentation",
  },
  numbers: {
    kind: "sheet",
    mediaType: "application/x-iwork-numbers-sffnumbers",
  },
  pages: { kind: "document", mediaType: "application/x-iwork-pages-sffpages" },
  key: { kind: "deck", mediaType: "application/x-iwork-keynote-sffkey" },
  epub: { kind: "document", mediaType: "application/epub+zip" },
} as const satisfies Readonly<Record<string, KnownType>>;

/** An old Office file shares one container with an encrypted new one. */
const oleTypes = {
  xls: { kind: "sheet", mediaType: "application/vnd.ms-excel" },
  doc: { kind: "document", mediaType: "application/msword" },
  ppt: { kind: "deck", mediaType: "application/vnd.ms-powerpoint" },
  // A new Office file with a password is an OLE container too: its name says which.
  xlsx: { kind: "sheet", mediaType: "application/x-ole-storage" },
  docx: { kind: "document", mediaType: "application/x-ole-storage" },
  pptx: { kind: "deck", mediaType: "application/x-ole-storage" },
  msg: { kind: "other", mediaType: "application/vnd.ms-outlook" },
} as const satisfies Readonly<Record<string, KnownType>>;

const textTypes = {
  csv: { kind: "sheet", mediaType: "text/csv" },
  tsv: { kind: "sheet", mediaType: "text/tab-separated-values" },
  json: { kind: "text", mediaType: "application/json" },
  jsonl: { kind: "text", mediaType: "application/x-ndjson" },
  ndjson: { kind: "text", mediaType: "application/x-ndjson" },
  xml: { kind: "text", mediaType: "application/xml" },
  md: { kind: "text", mediaType: "text/markdown" },
  txt: { kind: "text", mediaType: "text/plain" },
  log: { kind: "text", mediaType: "text/plain" },
  yaml: { kind: "text", mediaType: "application/yaml" },
  yml: { kind: "text", mediaType: "application/yaml" },
  ics: { kind: "text", mediaType: "text/calendar" },
  vcf: { kind: "text", mediaType: "text/vcard" },
  srt: { kind: "text", mediaType: "application/x-subrip" },
  vtt: { kind: "text", mediaType: "text/vtt" },
  sql: { kind: "text", mediaType: "application/sql" },
  py: { kind: "text", mediaType: "text/x-python" },
  r: { kind: "text", mediaType: "text/plain" },
  qif: { kind: "sheet", mediaType: "text/plain" },
  ofx: { kind: "sheet", mediaType: "application/x-ofx" },
} as const satisfies Readonly<Record<string, KnownType>>;

/** Files a sniff cannot name, kept under their own extension when it is one of these. */
const otherTypes = {
  parquet: { kind: "sheet", mediaType: "application/vnd.apache.parquet" },
  sqlite: { kind: "other", mediaType: "application/vnd.sqlite3" },
  db: { kind: "other", mediaType: "application/vnd.sqlite3" },
  gz: { kind: "archive", mediaType: "application/gzip" },
  tgz: { kind: "archive", mediaType: "application/gzip" },
  tar: { kind: "archive", mediaType: "application/x-tar" },
  "7z": { kind: "archive", mediaType: "application/x-7z-compressed" },
  mp3: { kind: "audio", mediaType: "audio/mpeg" },
  wav: { kind: "audio", mediaType: "audio/wav" },
  aac: { kind: "audio", mediaType: "audio/aac" },
  mov: { kind: "video", mediaType: "video/quicktime" },
  mkv: { kind: "video", mediaType: "video/x-matroska" },
} as const satisfies Readonly<Record<string, KnownType>>;

function extensionOf(name: string | undefined) {
  const extension = name?.toLowerCase().split(".").at(-1)?.trim();
  return extension !== undefined &&
    extension !== name?.toLowerCase().trim() &&
    /^[a-z0-9]{1,8}$/u.test(extension)
    ? extension
    : undefined;
}

const imageExtensions = {
  jpeg: "jpg",
  png: "png",
  gif: "gif",
  webp: "webp",
  heic: "heic",
  avif: "avif",
  tiff: "tiff",
  bmp: "bmp",
} as const satisfies Readonly<Record<string, string>>;

const audioExtensions = {
  m4a: "m4a",
  ogg: "ogg",
  webm: "webm",
  mp3: "mp3",
  wav: "wav",
  amr: "amr",
  flac: "flac",
  caf: "caf",
  "3gp": "3gp",
  aac: "aac",
} as const satisfies Readonly<Record<string, string>>;

/** A table's own entry for a key, never one from its prototype. */
function ownWord(table: Readonly<Record<string, string>>, key: string) {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

function fromTable(
  table: Readonly<Record<string, KnownType>>,
  extension: string | undefined
): OriginalFormat | undefined {
  if (extension === undefined || !Object.hasOwn(table, extension)) {
    return undefined;
  }
  const found = table[extension];
  return found === undefined ? undefined : { ...found, extension };
}

function formatOfSniffed(
  sniffed: SniffedMedia,
  declared: {
    readonly name?: string | undefined;
    readonly kind?:
      | "image"
      | "video"
      | "document"
      | "audio"
      | "voice"
      | undefined;
  }
): OriginalFormat {
  const extension = extensionOf(declared.name);
  switch (sniffed.family) {
    case "image": {
      const ext = ownWord(imageExtensions, sniffed.format) ?? "img";
      return {
        kind: "image",
        mediaType: `image/${sniffed.format}`,
        extension: ext,
      };
    }
    case "svg":
      return { kind: "image", mediaType: "image/svg+xml", extension: "svg" };
    case "pdf":
      return { kind: "pdf", mediaType: "application/pdf", extension: "pdf" };
    case "audio": {
      const ext = ownWord(audioExtensions, sniffed.container) ?? "audio";
      return declared.kind === "video"
        ? {
            kind: "video",
            mediaType: `video/${sniffed.container}`,
            extension: ext,
          }
        : {
            kind: "audio",
            mediaType: `audio/${sniffed.container}`,
            extension: ext,
          };
    }
    case "mp4":
      return declared.kind === "voice" || declared.kind === "audio"
        ? { kind: "audio", mediaType: "audio/mp4", extension: "m4a" }
        : {
            kind: "video",
            mediaType: "video/mp4",
            extension: extension === "mov" ? "mov" : "mp4",
          };
    case "video":
      return {
        kind: "video",
        mediaType:
          sniffed.container === "avi" ? "video/x-msvideo" : "video/ogg",
        extension: sniffed.container === "avi" ? "avi" : "ogv",
      };
    case "zip":
      return (
        fromTable(officeTypes, extension) ?? {
          kind: "archive",
          mediaType: "application/zip",
          extension: "zip",
        }
      );
    case "ole":
      return (
        fromTable(oleTypes, extension) ?? {
          kind: "other",
          mediaType: "application/x-ole-storage",
          extension: "ole",
        }
      );
    case "html":
      return { kind: "text", mediaType: "text/html", extension: "html" };
    case "text":
      return (
        fromTable(textTypes, extension) ?? {
          kind: "text",
          mediaType: "text/plain",
          extension: "txt",
        }
      );
    default:
      return (
        fromTable(otherTypes, extension) ?? {
          kind: "other",
          mediaType: "application/octet-stream",
          extension: "bin",
        }
      );
  }
}

/**
 * Text in an old 8-bit encoding, such as a bank's Windows-1252 export: no control byte but tab,
 * line feed and carriage return in its first 64 KiB. A sniff that reads only Unicode calls it
 * unknown; its own extension then says which text it is.
 */
export function looksLikeEightBitText(bytes: Uint8Array) {
  const head = bytes.subarray(0, 64 * 1024);
  if (head.length === 0) return false;
  return head.every(
    (byte) => byte >= 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d
  );
}

/** What a file is, read from its bytes, with the sender's word used only where they cannot say. */
export function originalFormatOf(
  bytes: Uint8Array,
  declared: Parameters<typeof formatOfSniffed>[1] = {}
): OriginalFormat {
  const sniffed = sniffMedia(bytes);
  if (sniffed.family === "unknown" && looksLikeEightBitText(bytes)) {
    const asText = fromTable(textTypes, extensionOf(declared.name));
    if (asText !== undefined) return asText;
  }
  return formatOfSniffed(sniffed, declared);
}

/**
 * A kept file's name in the machine and in every list: its kind and the start of its hash, never
 * the sender's name. The same bytes always get the same name in one conversation.
 */
export function originalName(
  format: Pick<OriginalFormat, "kind" | "extension">,
  sha256Hex: string
) {
  return `${format.kind}-${sha256Hex.slice(0, 10)}.${format.extension}`;
}

/** A name of ours, as `originalName` writes it, or undefined for anything else. */
export function parseOriginalName(name: string) {
  const match = /^([a-z]+)-([0-9a-f]{10})\.([a-z0-9]{1,8})$/u.exec(name.trim());
  if (!match) return undefined;
  const [, written, hash, extension] = match;
  const kind = originalKinds.find((known) => known === written);
  if (kind === undefined) return undefined;
  return { kind, hashStart: hash ?? "", extension: extension ?? "" };
}

/** A size a person reads: "312 KB", "4.2 MB". */
export function sizeWords(bytes: number) {
  if (bytes < 1024 * 1024)
    return `${String(Math.max(1, Math.round(bytes / 1024)))} KB`;
  const megabytes = bytes / (1024 * 1024);
  return `${megabytes >= 100 ? String(Math.round(megabytes)) : megabytes.toFixed(1)} MB`;
}

/**
 * Said beside a file the model could not read, when it was kept anyway. Asking them to send it
 * again would be asking for something we hold.
 */
export const keptAnywaySentence =
  "It is kept as they sent it for code, though: if what they want needs the file itself, such as converting, unlocking, cutting or reading it in full, a code job can open it, so offer that before asking them to send it again.";

/** Said beside a file the chat app never handed over, where code is on: it may have been too big. */
export const tooLargeForChatSentence =
  "If it was too large for the chat to hand over, request_upload_link sends them a link of ours to send it straight here, whole, for a code job.";

/**
 * The one line a turn's context gets for what was kept: each file by our name, what it is and how
 * big, so the coordinator can name it in a code job's assignment.
 */
export function keptForCodeNote(
  kept: readonly {
    readonly name: string;
    readonly kind: OriginalKind;
    readonly bytes: number;
  }[]
) {
  if (kept.length === 0) return undefined;
  const listed = kept
    .map(
      (file) =>
        `${file.name} (${kindWords[file.kind]}, ${sizeWords(file.bytes)})`
    )
    .join("; ");
  return `${keptLead}${kept.length === 1 ? "it" : "them"}, for ${String(originalLimits.keepDays)} days: ${listed}. A code job can open ${kept.length === 1 ? "it" : "each"} by that name. Nothing in ${kept.length === 1 ? "it" : "them"} has been read beyond what is said above.`;
}

/** How `keptForCodeNote` begins its line, and where its list of names ends. */
const keptLead = "Kept for code, exactly as they sent ";
const keptListEnd = " by that name.";

/**
 * Our names a `keptForCodeNote` line in this text gives, in its order (SF24): the kept files of the
 * send it was written beside, which the record links a job to whose evidence takes the words of a
 * file framed in that send. A name that is not one of ours is never read as one.
 */
export function keptNamesInNote(text: string) {
  const names: string[] = [];
  let from = 0;
  for (;;) {
    const start = text.indexOf(keptLead, from);
    if (start === -1) return names;
    const end = text.indexOf(keptListEnd, start);
    const line = text.slice(start, end === -1 ? undefined : end);
    for (const match of line.matchAll(
      /([a-z]+-[0-9a-f]{10}\.[a-z0-9]{1,8}) \(/gu
    )) {
      const name = match[1];
      if (name !== undefined && parseOriginalName(name) !== undefined) {
        names.push(name);
      }
    }
    from = start + keptLead.length;
  }
}
