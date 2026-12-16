/**
 * What a recipe run made, taken off the machine only through our checks (workspace round, HX-F;
 * decisions HX84 and HX16). A file goes to them only when it is a kind we hand back, holds nothing
 * that runs or reaches out (the media port's `inspectFile`, read in place with nothing rendered),
 * and every formula in a workbook is proved safe (`formulaVerdict`); a CSV holds no cell a
 * spreadsheet would run. Anything that cannot be vouched for is refused, never sent. A page spec
 * becomes one of our own pages (`checkCodePage`), drawn by our renderer, kept as `make_page` keeps
 * one, and refreshed in place on the next run so its links keep opening it. Each kept thing is a
 * made file of theirs, in their conversation's prefix, gone with it and with "forget".
 */
import { randomUUID } from "node:crypto";
import type { productionComposition } from "@compose/production";
import type { ControlPlane } from "@core/control-plane/types";
import { checkCodePage } from "@core/compute/code-page";
import { csvRefusalDetail } from "@core/media/active-content";
import { csvRefusal, formulaVerdict } from "@core/media/safe-formula";
import { assemblePage } from "@core/pages/assemble";
import { storedPageMediaType } from "@core/pages/model";
import type { Ctl } from "@core/ports/common";
import { db } from "@db";
import { pageZoneOf } from "../pages/zone";
import { replaceRecipePage } from "@db/services/code-recipes";
import type { RecipeMade } from "@db/services/code-recipes";
import {
  fileLabel,
  keepMadeFile,
  madeFileDays,
  madePrefixOf,
} from "@agent/lib/documents/files";
import { logFailure } from "@agent/lib/messaging/trace";
import type { MadeOff } from "./recipe-run";

type Stack = ReturnType<typeof productionComposition.stackFor>;

/** The kinds of file a recipe hands back, by what their bytes are, and their media types. */
const handedBack = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  pdf: "application/pdf",
  csv: "text/csv",
  txt: "text/plain",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  zip: "application/zip",
} as const;
type HandedBack = keyof typeof handedBack;

function isHandedBack(extension: string): extension is HandedBack {
  return Object.hasOwn(handedBack, extension);
}

function extensionOf(name: string): HandedBack | undefined {
  const extension = name.toLowerCase().split(".").at(-1) ?? "";
  return isHandedBack(extension) ? extension : undefined;
}

const starts = (bytes: Uint8Array, magic: readonly number[]) =>
  magic.every((byte, index) => bytes[index] === byte);

/** Whether the bytes are what the name says, by their first bytes. */
function bytesAre(extension: HandedBack, bytes: Uint8Array) {
  switch (extension) {
    case "xlsx":
    case "docx":
    case "pptx":
    case "zip":
      return starts(bytes, [0x50, 0x4b, 0x03, 0x04]);
    case "pdf":
      return starts(bytes, [0x25, 0x50, 0x44, 0x46]);
    case "png":
      return starts(bytes, [0x89, 0x50, 0x4e, 0x47]);
    case "jpg":
    case "jpeg":
      return starts(bytes, [0xff, 0xd8, 0xff]);
    default: {
      // Text: UTF-8 with no NUL.
      if (bytes.includes(0)) return false;
      try {
        new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        return true;
      } catch {
        return false;
      }
    }
  }
}

/**
 * A CSV refused, for its person to be told which file and why (B2S1): a recipe kept before the
 * semicolon and bar readings has no code job to write it another way. `title` is the file's own
 * title from the recipe their yes saw; `detail` is the closed-set words of `csvRefusalDetail`.
 */
interface RefusedCsv {
  readonly title: string;
  readonly why: "csv_formula";
  readonly detail: string;
}

type Admission =
  | { readonly ok: true; readonly mediaType: string; readonly format: string }
  | {
      readonly ok: false;
      readonly csv?: Omit<RefusedCsv, "title"> | undefined;
    };

/**
 * Whether a made file may go to them, fail closed (HX16): a kind we hand back, the bytes it says,
 * nothing active, every formula proved safe, no CSV cell a spreadsheet would run.
 */
async function admitMadeFile(
  media: Pick<Stack["media"], "inspectFile">,
  file: Pick<MadeOff, "name" | "bytes">,
  ctl: Ctl
): Promise<Admission> {
  const extension = extensionOf(file.name);
  if (extension === undefined || !bytesAre(extension, file.bytes))
    return { ok: false };
  const mediaType = handedBack[extension];
  if (extension === "csv") {
    const text = new TextDecoder().decode(file.bytes);
    const refusal = csvRefusal(text, "csv");
    return refusal === undefined
      ? { ok: true, mediaType, format: "csv" }
      : {
          ok: false,
          csv: { why: "csv_formula", detail: csvRefusalDetail(refusal) },
        };
  }
  if (
    extension === "txt" ||
    extension === "png" ||
    extension === "jpg" ||
    extension === "jpeg"
  ) {
    return {
      ok: true,
      mediaType,
      format: extension === "jpg" ? "jpeg" : extension,
    };
  }
  // A container or a PDF is read for what it holds, or it is not handed back at all.
  if (media.inspectFile === undefined) return { ok: false };
  const inspected = await media
    .inspectFile(
      { bytes: file.bytes, maxInflatedBytes: 200 * 1024 * 1024, maxMs: 20_000 },
      ctl
    )
    .catch(() => undefined);
  if (inspected === undefined || inspected.active.length > 0)
    return { ok: false };
  const names = { sheets: inspected.sheets, names: inspected.names };
  if (
    inspected.formulas.some(
      (formula) => !formulaVerdict(formula.text, names).safe
    )
  ) {
    return { ok: false };
  }
  return { ok: true, mediaType, format: extension };
}

const dayMs = 86_400_000;

/**
 * Keeps what a run made, each through the checks, and its page. What could not be vouched for is
 * left on the machine, which goes with the run, and the run says it was refused.
 */
export async function keepRecipeOutputs(input: {
  readonly stack: Stack;
  readonly ctl: Ctl;
  readonly plane: ControlPlane;
  readonly conversationId: string;
  readonly userId: string;
  readonly market: string;
  readonly made: readonly MadeOff[];
  readonly page?: { readonly text: string; readonly title: string } | undefined;
  /** The page the last run kept, refreshed in place while it is still live. */
  readonly lastPageId?: string | undefined;
  readonly now: number;
}): Promise<
  | { readonly ok: true; readonly made: readonly RecipeMade[] }
  | {
      readonly ok: false;
      readonly failure: "made_refused" | "page_refused";
      /** Which CSV, and why, when that is what was refused. */
      readonly refused?: RefusedCsv | undefined;
    }
> {
  const { stack, ctl } = input;
  const admitted: {
    readonly file: MadeOff;
    readonly mediaType: string;
    readonly format: string;
  }[] = [];
  for (const file of input.made) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One file at a time, each read in place.
    const admission = await admitMadeFile(stack.media, file, ctl);
    if (!admission.ok) {
      return admission.csv === undefined
        ? { ok: false, failure: "made_refused" }
        : {
            ok: false,
            failure: "made_refused",
            refused: { title: file.title, ...admission.csv },
          };
    }
    admitted.push({
      file,
      mediaType: admission.mediaType,
      format: admission.format,
    });
  }
  const made: RecipeMade[] = [];
  for (const { file, mediaType, format } of admitted) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Kept in order, as they are sent.
    const kept = await keepMadeFile({
      stack,
      ctl,
      conversationId: input.conversationId,
      userId: input.userId,
      market: input.market,
      kind: mediaType.startsWith("image/") ? "image" : "document",
      file: { name: file.name, mediaType, bytes: file.bytes, format },
      title: file.title,
    });
    if (kept) made.push({ id: kept.row.id, title: file.title, kind: "file" });
  }
  if (input.page) {
    const checked = checkCodePage({
      text: input.page.text,
      title: input.page.title,
    });
    if (!checked.ok) return { ok: false, failure: "page_refused" };
    const page = assemblePage(checked.page, {
      checkedAt: input.now,
      until: input.now + madeFileDays * dayMs,
      madeBy: fileLabel(input.plane, input.market),
      seen: new Map(),
      leftOff: {
        email: input.plane.copy.hostedPages.leftOffEmail,
        number: input.plane.copy.hostedPages.leftOffNumber,
      },
      zone: await pageZoneOf(input.conversationId),
    });
    const bytes = new TextEncoder().encode(JSON.stringify(page));
    const refreshed = await refreshPage({
      ...input,
      bytes,
      title: page.title,
    });
    if (refreshed !== undefined) {
      made.push({ id: refreshed, title: page.title, kind: "page" });
    } else {
      const kept = await keepMadeFile({
        stack,
        ctl,
        conversationId: input.conversationId,
        userId: input.userId,
        market: input.market,
        kind: "page",
        file: {
          format: "page",
          name: "page.json",
          mediaType: storedPageMediaType,
          bytes,
        },
        title: page.title,
        page: { checkedAt: input.now, sources: [] },
        linkHours: madeFileDays * 24,
        keepDays: madeFileDays,
      });
      if (kept) made.push({ id: kept.row.id, title: page.title, kind: "page" });
    }
  }
  return { ok: true, made };
}

/** The last run's page, drawn again in place. Its id, or undefined when a new one is needed. */
async function refreshPage(input: {
  readonly stack: Stack;
  readonly ctl: Ctl;
  readonly conversationId: string;
  readonly lastPageId?: string | undefined;
  readonly bytes: Uint8Array;
  readonly title: string;
  readonly now: number;
}) {
  if (input.lastPageId === undefined) return undefined;
  const blobKey = `${madePrefixOf(input.conversationId)}/${randomUUID().replaceAll("-", "")}`;
  try {
    await input.stack.blob.put(
      blobKey,
      input.bytes,
      { mediaType: storedPageMediaType },
      input.ctl
    );
    const swapped = await replaceRecipePage(db, {
      pageId: input.lastPageId,
      conversationId: input.conversationId,
      blobKey,
      bytes: input.bytes.byteLength,
      title: input.title,
      checkedAt: input.now,
      now: input.now,
    });
    if (!swapped) {
      await input.stack.blob.delete(blobKey, input.ctl).catch(() => undefined);
      return undefined;
    }
    await input.stack.blob
      .delete(swapped.replaced, input.ctl)
      .catch(() => undefined);
    return input.lastPageId;
  } catch (cause) {
    logFailure("recipe page", cause);
    await input.stack.blob.delete(blobKey, input.ctl).catch(() => undefined);
    return undefined;
  }
}
