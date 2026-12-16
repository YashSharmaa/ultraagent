/**
 * A file made for them on this job's machine, handed back (decisions HX16 and HX17). It goes the way
 * every made file goes: kept under their conversation for `madeFileDays`, with its row, and sent
 * with the job's result, a picture as a picture.
 *
 * Before it is kept, our code reads it in place for anything that could run or reach out, with the
 * adapter's own readers and never with what the machine says about it: a macro, an embedded
 * object, a link to another workbook, a field that pulls in a file, a PDF's script, an attached
 * file, an SVG's script. Its formulas must each be proved safe or be theirs word for word, and each
 * must hold its value. A CSV may hold no cell a spreadsheet would run. Its words are read back by a
 * different reader than the code that wrote them, for the card guard and for the judge.
 *
 * Every hand-back is a version of its name, so an earlier one can come back exactly as it was: by
 * its id, with nothing run, which is how "undo that" works.
 */
import { posix } from "node:path";
import type { ToolContext } from "eve/tools";
import { z } from "zod";
import { formats } from "@core/ports/formats";
import { keepMadeFile, madeFileDays } from "@agent/lib/documents/files";
import { noteComputeFile } from "@agent/lib/compute/file-metrics";
import { noteFileInJob } from "@agent/lib/compute/job-files";
import { keptOf } from "@agent/lib/compute/kept";
import { jobScope, outsideAJob } from "@agent/lib/compute/scope";
import type { JobScope } from "@agent/lib/compute/scope";
import { readVersion, versionsOf } from "@agent/lib/compute/versions";
import { ownerOf } from "@agent/lib/compute/workspace/places";
import { workspaceRoom } from "@agent/lib/compute/workspace/quota";
import { findOriginal, readOriginal } from "@agent/lib/media/originals";
import controlPlane from "@config/control-plane";
import { logFailure } from "@agent/lib/messaging/trace";
import { exitResult } from "@agent/lib/orchestration/exit";
import { recordEvidence } from "@agent/lib/orchestration/worker";
import { turnStack } from "@agent/lib/turn-stack";
import {
  handBackFormOf,
  handBackVerdict,
  handBackWords,
} from "@core/media/active-content";
import type { HandBackRefusal, HandBackForm } from "@core/media/active-content";
import { sizeWords } from "@core/media/originals";
import {
  declaredImageSize,
  pictureMetadataOf,
  sniffMedia,
} from "@core/media/sniff";
import type { Ctl } from "@core/ports/common";
import { hostOfAddress } from "@core/browser/domains";
import { scanForCards } from "@core/safety/card-guard";
import { asUntrustedData } from "@core/safety/untrusted";
import { db } from "@db";
import { evidenceOfTask } from "@db/services/tasks";
import { registeredTool, toolWords } from "@agent/lib/registry/define";

const handBackFileWords = toolWords("tool/hand-back-file");

/** The largest file one hand-back takes: what a chat app takes as a document. */
export const handBackLimits = {
  maxBytes: 50 * 1024 * 1024,
  maxInflatedBytes: 512 * 1024 * 1024,
  inspectMs: 30_000,
  readBackChars: 3000,
} as const;

const inputSchema = z
  .object({
    path: z
      .string()
      .trim()
      .min(1)
      .max(400)
      .optional()
      .describe(handBackFileWords.parameter("path")),
    version: formats
      .uuid()
      .optional()
      .describe(handBackFileWords.parameter("version")),
    original: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .optional()
      .describe(handBackFileWords.parameter("original")),
    title: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .describe(handBackFileWords.parameter("title")),
    name: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .optional()
      .describe(handBackFileWords.parameter("name")),
    made_from: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .optional()
      .describe(handBackFileWords.parameter("made_from")),
    source_evidence: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .optional()
      .describe(handBackFileWords.parameter("source_evidence")),
  })
  .refine(
    (input) =>
      [input.path, input.version, input.original].filter(
        (value) => value !== undefined
      ).length === 1,
    { message: "Give exactly one of path, version or original." }
  );

type HandBackInput = z.infer<typeof inputSchema>;
type Stack = Awaited<ReturnType<typeof turnStack>>["stack"];

/** A name they can save it under: plain characters, and the extension its bytes have. */
function nameFor(given: string | undefined, fallback: string) {
  const base = (given ?? fallback).split(/[\\/]/u).at(-1) ?? "file";
  const plain = base
    .replaceAll(/[^\w .()-]+/gu, "_")
    .replace(/^[.\s]+/u, "")
    .trim()
    .slice(-80);
  return plain === "" ? "file" : plain;
}

function refused(market: string, why: HandBackRefusal, detail?: string) {
  noteComputeFile({ market, kind: "hand_back", outcome: "refused", type: why });
  return {
    handed_back: false,
    why,
    message:
      detail === undefined
        ? handBackWords(why)
        : `${handBackWords(why)} (${detail})`,
  };
}

/** The formulas of the file this was made from, read by the same reader, for what was theirs. */
async function theirFormulas(
  scope: JobScope,
  madeFrom: string | undefined,
  stack: Stack,
  ctl: Ctl
): Promise<readonly string[]> {
  if (madeFrom === undefined || stack.media.inspectFile === undefined)
    return [];
  const bytes = /^[0-9a-f-]{36}$/u.test(madeFrom)
    ? (await readVersion(scope.conversationId, madeFrom, stack.blob, ctl))
        ?.bytes
    : await (async () => {
        const found = await findOriginal(
          scope.conversationId,
          madeFrom,
          stack.blob,
          ctl
        );
        return found === undefined
          ? undefined
          : readOriginal(found, stack.blob, ctl);
      })();
  if (bytes === undefined || sniffMedia(bytes).family !== "zip") return [];
  const inspection = await stack.media
    .inspectFile(
      {
        bytes,
        maxInflatedBytes: handBackLimits.maxInflatedBytes,
        maxMs: handBackLimits.inspectMs,
      },
      ctl
    )
    .catch(() => undefined);
  return inspection?.formulas.map((formula) => formula.text) ?? [];
}

/** Its words read back by a reader that did not write them, for the card guard and the judge. */
async function readBack(
  form: HandBackForm,
  bytes: Uint8Array,
  stack: Stack,
  ctl: Ctl
): Promise<{ readonly text: string; readonly facts: string }> {
  if (form.family === "pdf") {
    const checked = await stack.media.checkPdf(
      { bytes, maxMs: 10_000, maxTextChars: 2_000_000 },
      ctl
    );
    return { text: checked.text, facts: `${String(checked.pages)} pages` };
  }
  if (form.family === "office") {
    const extracted = await stack.media.extractText(
      {
        bytes,
        format: "zip",
        maxChars: 400_000,
        maxInflatedBytes: handBackLimits.maxInflatedBytes,
        maxMs: 10_000,
      },
      ctl
    );
    return { text: extracted.text, facts: extracted.kind };
  }
  if (form.family === "text") {
    return { text: new TextDecoder().decode(bytes), facts: "text" };
  }
  if (form.family === "image") {
    const sniffed = sniffMedia(bytes);
    const size =
      sniffed.family === "image"
        ? declaredImageSize(bytes, sniffed.format)
        : undefined;
    return {
      text: "",
      facts:
        size === undefined
          ? "a picture"
          : `a picture, ${String(size.width)} × ${String(size.height)} px`,
    };
  }
  return { text: "", facts: form.family };
}

/** Where a page's file came from, as our own tool recorded it, never as a model said. */
async function sourceOf(scope: JobScope, evidenceId: string | undefined) {
  if (evidenceId === undefined) return undefined;
  const items = await evidenceOfTask(db, scope.worker.taskId);
  const item = items.find(
    (candidate) =>
      candidate.id === evidenceId && candidate.source === "bring_page_file"
  );
  return item?.url;
}

/**
 * A file's title and name through the exit check (RSA85, known issue RSA81-code): both are the code
 * agent's own words, said with the file and kept as its name, and a code job can bring a page's file
 * or their mail in. Where the job's steering explains either, or the check fails, the title is our
 * own words and the name the file's kind alone; otherwise both go as given.
 */
async function namedChecked(
  scope: JobScope,
  file: {
    readonly name: string;
    readonly title: string;
    readonly extension: string;
  }
) {
  const pieces = [file.title, file.name];
  const explained = await Promise.resolve()
    .then(() => evidenceOfTask(db, scope.task.id))
    .then((evidence) =>
      exitResult({
        market: scope.market,
        subject: scope.task.subjectHash,
        traceId: scope.task.traceId,
        request: scope.task.request,
        evidence,
        taskId: scope.task.id,
        pieces,
        where: "code_file",
      })
    )
    .catch((cause: unknown) => {
      logFailure("hand back exit", cause);
      return new Set(pieces);
    });
  if (!pieces.some((piece) => explained.has(piece))) return file;
  return {
    title: controlPlane.copy.tasks.heldFileTitle,
    name: file.extension === "" ? "file" : `file.${file.extension}`,
  };
}

/** Keeps it as made for them, and says which version of its name it is. */
async function keep(
  context: ToolContext,
  scope: JobScope,
  stack: Stack,
  ctl: Ctl,
  given: {
    readonly name: string;
    readonly title: string;
    readonly bytes: Uint8Array;
    readonly form: Pick<HandBackForm, "mediaType" | "extension" | "picture">;
    readonly readBack: string;
    readonly what: string;
    /** What of their own Office file this edit kept, compared by our code (HX122). */
    readonly compared?: string | undefined;
  }
) {
  const file = {
    ...given,
    ...(await namedChecked(scope, {
      name: given.name,
      title: given.title,
      extension: given.form.extension.replace(/^\./u, ""),
    })),
  };
  // Their workspace's quota holds at every status (HX171): what does not fit is said plainly.
  const room = await workspaceRoom({
    owner: await ownerOf(scope),
    store: stack.blob,
    ctl,
    adding: { bytes: file.bytes.byteLength, files: 1 },
  });
  if (!room.fits) {
    noteComputeFile({
      market: scope.market,
      kind: "hand_back",
      outcome: "refused",
      type: "too_big",
    });
    return {
      handed_back: false,
      message: room.words ?? "Their workspace has no room for it.",
    };
  }
  const kept = await keepMadeFile({
    stack,
    ctl,
    conversationId: scope.conversationId,
    userId: scope.userId,
    market: scope.market,
    taskId: scope.rootId,
    kind: file.form.picture ? "image" : "document",
    file: {
      name: file.name,
      mediaType: file.form.mediaType,
      bytes: file.bytes,
      format: file.form.extension,
    },
    title: file.title,
  });
  if (!kept) {
    noteComputeFile({
      market: scope.market,
      kind: "hand_back",
      outcome: "failed",
    });
    return {
      handed_back: false,
      message: "The file could not be kept for them just now. Try once more.",
    };
  }
  const versions = await versionsOf(scope.conversationId).catch(() => []);
  const version = versions.find((candidate) => candidate.id === kept.row.id);
  const evidenceId = await recordEvidence(context, {
    kind: "file_readback",
    source: "hand_back_file",
    text: [
      `Handed back to them: ${file.name} (${sizeWords(file.bytes.byteLength)}), ${file.what}.`,
      version === undefined
        ? undefined
        : `Version ${String(version.version)} of ${String(version.of)} of that name.`,
      file.compared,
      file.readBack === ""
        ? undefined
        : `Read back from the file itself:\n${file.readBack}`,
    ]
      .filter((line) => line !== undefined)
      .join("\n"),
  });
  noteComputeFile({ market: scope.market, kind: "hand_back", outcome: "ok" });
  return {
    handed_back: true,
    file_id: kept.row.id,
    name: file.name,
    version: version?.version,
    of: version?.of,
    goes_as: file.form.picture ? "a picture" : "a file",
    kept_days: madeFileDays,
    evidence_id: evidenceId,
    note: "It goes to them with your result. List this file_id in made_files. Any claim about what is in it cites this evidence_id, and only what was read back.",
  };
}

async function handBackMade(
  input: HandBackInput & { readonly path: string },
  context: ToolContext,
  scope: JobScope
) {
  const { stack, ctl } = await turnStack(context);
  const control = ctl(context.abortSignal);
  const sandbox = await context.getSandbox();
  const out = `${sandbox.resolvePath("out")}/`;
  const path = posix.normalize(
    input.path.startsWith("/") ? input.path : sandbox.resolvePath(input.path)
  );
  if (!path.startsWith(out)) {
    return refused(
      scope.market,
      "format_not_allowed",
      "only files under /workspace/out go back"
    );
  }
  const bytes = await sandbox.readBinaryFile({
    path,
    signal: context.abortSignal,
  });
  if (bytes === null) {
    return { handed_back: false, message: "There is no file at that path." };
  }
  if (bytes.byteLength === 0) return refused(scope.market, "empty");
  if (bytes.byteLength > handBackLimits.maxBytes)
    return refused(scope.market, "too_big");
  const name = nameFor(input.name, posix.basename(path));
  const sniffed = sniffMedia(bytes);
  const formed = handBackFormOf(sniffed, name);
  if (!formed.ok) return refused(scope.market, formed.why);
  const { form } = formed;
  // A picture made here goes without the camera data that can say where it was taken, whatever
  // the code that made it did. A page's own file goes exactly as the page has it (HX121).
  if (
    sniffed.family === "image" &&
    input.source_evidence === undefined &&
    pictureMetadataOf(bytes, sniffed.format).length > 0
  ) {
    return refused(scope.market, "picture_metadata");
  }
  const inspection =
    form.inspected && stack.media.inspectFile !== undefined
      ? await stack.media.inspectFile(
          {
            bytes,
            maxInflatedBytes: handBackLimits.maxInflatedBytes,
            maxMs: handBackLimits.inspectMs,
          },
          control
        )
      : undefined;
  // What runs or reaches out is said first: it is the reason that tells the code what to change.
  const theirs = await theirFormulas(scope, input.made_from, stack, control);
  if (form.inspected) {
    const found = handBackVerdict({ form, inspection, theirFormulas: theirs });
    if (!found.ok) return refused(scope.market, found.why, found.detail);
  }
  let read: Awaited<ReturnType<typeof readBack>>;
  try {
    read = await readBack(form, bytes, stack, control);
  } catch (cause) {
    logFailure("hand back read", cause);
    return refused(scope.market, "unreadable");
  }
  const verdict = handBackVerdict({
    form,
    inspection,
    text: form.family === "text" ? read.text : undefined,
    theirFormulas: theirs,
  });
  if (!verdict.ok) return refused(scope.market, verdict.why, verdict.detail);
  // No card number goes back in full, whatever the code meant to do with it.
  if (read.text !== "" && scanForCards(read.text).verdict === "card") {
    return refused(scope.market, "card_data");
  }
  const source = await sourceOf(scope, input.source_evidence);
  const host = source === undefined ? undefined : hostOfAddress(source);
  const compared =
    form.family === "office"
      ? await comparedWithTheirs(scope, input.made_from, path, context, {
          stack,
          ctl: control,
        })
      : undefined;
  const handed = await keep(context, scope, stack, control, {
    name,
    title: host === undefined ? input.title : `${input.title} (from ${host})`,
    bytes,
    form,
    compared: compared?.compared === true ? compared.words : undefined,
    what: [
      read.facts,
      verdict.formulas > 0
        ? `${String(verdict.formulas)} formulas, each proved safe or theirs`
        : undefined,
      source === undefined ? undefined : `from ${source}`,
    ]
      .filter((part) => part !== undefined)
      .join(", "),
    readBack: scanForCards(
      asUntrustedData(read.text.slice(0, handBackLimits.readBackChars))
    ).scrubbed,
  });
  // What of their file the edit kept goes with the result, so saying what was lost never rests on
  // the model having asked (HX122).
  return compared?.compared === true && handed.handed_back
    ? {
        ...handed,
        kept_everything: compared.keptEverything,
        lost: compared.lost,
        changed_parts: compared.changed,
      }
    : handed;
}

/** Their files whose parts our code compares (`keptOf`): Excel, PowerPoint and Word. */
const officeOriginals: ReadonlySet<string> = new Set(["xlsx", "pptx", "docx"]);

/**
 * Their own Word, Excel or PowerPoint file that this one was made from, compared with it part by
 * part by our own code in the machine (`keptOf`, HX122). Their original is written into `in/`
 * first when it is not there already. Undefined when it was made from no kept original of theirs,
 * or from one of another kind.
 */
async function comparedWithTheirs(
  scope: JobScope,
  madeFrom: string | undefined,
  edited: string,
  context: ToolContext,
  reach: { readonly stack: Stack; readonly ctl: Ctl }
) {
  if (madeFrom === undefined || /^[0-9a-f-]{36}$/u.test(madeFrom)) {
    return undefined;
  }
  try {
    const found = await findOriginal(
      scope.conversationId,
      madeFrom,
      reach.stack.blob,
      reach.ctl
    );
    if (found === undefined || !officeOriginals.has(found.extension)) {
      return undefined;
    }
    const sandbox = await context.getSandbox();
    const theirs = sandbox.resolvePath(`in/${found.name}`);
    // Only whether it is there: the stream is let go unread.
    const there = await sandbox.readFile({
      path: theirs,
      signal: context.abortSignal,
    });
    if (there === null) {
      // On the record before a byte goes in, so a forget of this file finds this job (SF19).
      const recorded = await noteFileInJob(
        { taskId: scope.task.id, rootId: scope.rootId },
        { conversationId: scope.conversationId, folder: found.folder },
        "compared"
      );
      if (!recorded) return undefined;
      await sandbox.writeBinaryFile({
        path: theirs,
        content: await readOriginal(found, reach.stack.blob, reach.ctl),
      });
    } else {
      await there.cancel().catch(() => undefined);
    }
    return await keptOf({
      sandbox,
      theirs,
      edited,
      signal: context.abortSignal,
    });
  } catch (cause) {
    logFailure("hand back kept", cause);
    return undefined;
  }
}

/** An earlier version, or their own file, exactly as it was: nothing runs, and no machine wakes. */
async function handBackKept(
  input: HandBackInput,
  context: ToolContext,
  scope: JobScope
) {
  const { stack, ctl } = await turnStack(context);
  const control = ctl(context.abortSignal);
  if (input.version !== undefined) {
    const read = await readVersion(
      scope.conversationId,
      input.version,
      stack.blob,
      control
    );
    if (!read) {
      return {
        handed_back: false,
        message:
          "No kept version of theirs has that id. bring_file with nothing lists them.",
      };
    }
    return keep(context, scope, stack, control, {
      name: read.version.name,
      title: input.title,
      bytes: read.bytes,
      form: {
        mediaType: read.version.mediaType,
        extension: read.version.format,
        picture: read.version.kind === "image",
      },
      what: `version ${String(read.version.version)} of ${String(read.version.of)}, exactly as it was`,
      readBack: "",
    });
  }
  const found = await findOriginal(
    scope.conversationId,
    input.original ?? "",
    stack.blob,
    control
  );
  if (!found) {
    return {
      handed_back: false,
      message:
        "No file of theirs is kept under that name. bring_file with nothing lists them.",
    };
  }
  if (found.bytes > handBackLimits.maxBytes)
    return refused(scope.market, "too_big");
  // A made file of this job's that is their file byte for byte: on the record first, so a forget of
  // their file ends this copy with the job's other made files (SF24). No record, no copy.
  const recorded = await noteFileInJob(
    { taskId: scope.task.id, rootId: scope.rootId },
    { conversationId: scope.conversationId, folder: found.folder },
    "handed"
  );
  if (!recorded) {
    return {
      handed_back: false,
      message:
        "That file could not be checked and kept just now. Try once more, then report it.",
    };
  }
  const bytes = await readOriginal(found, stack.blob, control);
  return keep(context, scope, stack, control, {
    name: nameFor(input.name, found.name),
    title: input.title,
    bytes,
    form: {
      mediaType: found.mediaType,
      extension: found.extension,
      picture: false,
    },
    what: "their own file, exactly as they sent it",
    readBack: "",
  });
}

export default registeredTool("tool/hand-back-file", {
  inputSchema,
  label: { start: () => "Hand a file back" },
  async execute(input, context) {
    const scope = await jobScope(context.session.auth);
    if (!scope) return { handed_back: false, message: outsideAJob };
    try {
      if (input.path !== undefined) {
        return await handBackMade(
          { ...input, path: input.path },
          context,
          scope
        );
      }
      return await handBackKept(input, context, scope);
    } catch (cause) {
      logFailure("hand back", cause);
      noteComputeFile({
        market: scope.market,
        kind: "hand_back",
        outcome: "failed",
      });
      return {
        handed_back: false,
        message:
          "That file could not be checked and kept just now. Try once more, then report it.",
      };
    }
  },
});
