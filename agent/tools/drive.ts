/**
 * Their own Google Docs, Sheets and Slides through `drive.file` (wave 9, 9E, decisions WA1 to
 * WA4). That scope reaches only the files we made in their Drive or they opened with us, so
 * nothing here looks round the rest of it.
 *
 * - `drive-make`: a file made for them in this chat (a workbook, a Word file, a deck, a CSV) saved
 *   into their Drive as a Google Sheet, Doc or Slides, with its link back ("make it a Google
 *   Sheet", WA-01). Only they can see it until they share it.
 * - `drive-find` and `drive-read`: the files this connection reaches, and one file's words.
 * - `drive-add-rows` and `drive-add-text`: rows at the end of a Sheet, typed values only and never
 *   a formula, or words at the end of a Doc, each after a yes that names the file as Google names
 *   it and shows exactly what goes in (CN6's way).
 * - `drive-export`: the whole file back in this chat as Office, for whole-file work in the coding
 *   workspace or an edit, which `drive-make` can save back as a new Google file.
 *
 * The scope is not one the client has had from the start: until the founders add it in Google's
 * console, every call says so plainly and no link asks for it (WA2).
 */
import { defineDynamic } from "eve/tools";
import { z } from "zod";
import { productionComposition } from "@compose/production";
import type { ConnectorAbility } from "@core/ports/connector";
import type { WorkFileKind } from "@core/ports/files";
import { connectorTextShown } from "@core/safety/connector-text";
import { db } from "@db";
import { conversationUserId } from "@db/services/files";
import { madeDocumentsOf } from "@db/services/work-files";
import { namedApproval } from "@agent/lib/connected/approval";
import { keepMadeFile, sendMadeFile } from "@agent/lib/documents/files";
import { accountField, onAccount } from "@agent/lib/google-workspace/accounts";
import { withConnectedAccount } from "@agent/lib/google-workspace/client";
import { asConnectorRead } from "@agent/lib/google-workspace/read";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { slotApproval } from "@agent/lib/messaging/taint";
import { logFailure } from "@agent/lib/messaging/trace";
import {
  askableTools,
  resolveConnectedTools,
  unaskableAbilities,
} from "@agent/lib/tool-scope";
import { turnStack } from "@agent/lib/turn-stack";
import { registeredTool, toolWords } from "@agent/lib/registry/define";

const driveMakeWords = toolWords("tool/drive-make");

const google = "google";

/** What each kind of Google file is made from, by the made file's media type. */
const kindOfMedia = new Map<string, WorkFileKind>([
  [
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "spreadsheet",
  ],
  ["text/csv", "spreadsheet"],
  ["application/vnd.oasis.opendocument.spreadsheet", "spreadsheet"],
  [
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "document",
  ],
  ["text/plain", "document"],
  ["application/vnd.oasis.opendocument.text", "document"],
  [
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "presentation",
  ],
]);

const kindWords: Readonly<Record<WorkFileKind, string>> = {
  spreadsheet: "Google Sheet",
  document: "Google Doc",
  presentation: "Google Slides",
};

const wantedKinds = {
  sheet: "spreadsheet",
  doc: "document",
  slides: "presentation",
} as const;

function mediaOf(mediaType: string) {
  return mediaType.split(";")[0]?.trim().toLowerCase() ?? "";
}

const makeSchema = z.object({
  file: z
    .string()
    .trim()
    .max(200)
    .optional()
    .describe(driveMakeWords.parameter("file")),
  as: z.enum(["sheet", "doc", "slides"]).optional(),
  name: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .optional()
    .describe(driveMakeWords.parameter("name")),
  account: accountField,
});

export const driveMake = registeredTool("tool/drive-make", {
  availableInSubagents: false,
  inputSchema: makeSchema,
  async execute(input, ctx) {
    const turn = turnAttributes(ctx.session.auth);
    if (!turn)
      return {
        made: false,
        note: "This only works in a conversation with the person.",
      };
    const made = await madeDocumentsOf(turn.conversationId, new Date());
    const words = input.file?.toLowerCase();
    const wanted = input.as === undefined ? undefined : wantedKinds[input.as];
    const pick = made.find((row) => {
      const kind = kindOfMedia.get(mediaOf(row.mediaType));
      if (kind === undefined) return false;
      if (wanted !== undefined && kind !== wanted) return false;
      return (
        words === undefined ||
        row.name.toLowerCase().includes(words) ||
        row.title.toLowerCase().includes(words)
      );
    });
    if (pick === undefined) {
      return {
        made: false,
        note:
          made.length === 0
            ? "Nothing has been made in this chat for Google to take, or it is past its 7 days. Make the file first (a workbook, a Word file or a deck), then save it to Drive."
            : `No file made here matches that. Made here: ${made.map((row) => row.name).join(", ")}. A Sheet is made from a workbook or a CSV, a Doc from a Word file, Slides from a deck.`,
      };
    }
    const kind = kindOfMedia.get(mediaOf(pick.mediaType)) ?? "document";
    const name =
      input.name ?? pick.title.replace(/\.(?:xlsx|csv|docx|pptx|txt)$/iu, "");
    const file = await onAccount(input.account, () =>
      withConnectedAccount(
        ctx,
        google,
        "files",
        "files.write",
        async (stack, access, ctl) => {
          const bytes = await stack.blob.get(pick.blobKey, ctl);
          if (bytes === undefined) return undefined;
          const { plane } = await productionComposition.source.effective();
          return stack.files.create(
            {
              access,
              name,
              kind,
              // Our app's own folder in their Drive, by the product's name, never its root (DFO1).
              folder: { kind: "app", name: plane.product.name },
              source: { bytes, mediaType: mediaOf(pick.mediaType) },
            },
            ctl
          );
        }
      )
    );
    if (file === undefined) {
      return {
        made: false,
        note: "That file's copy here has gone, so nothing went to Drive. Offer to make it again.",
      };
    }
    return asConnectorRead(
      ctx,
      JSON.stringify({
        made: true,
        kind: kindWords[kind],
        name: connectorTextShown(file.name, 200),
        link: file.url ?? null,
        note: "It is in their Drive, and only they can see it. Give them the link in one short line.",
      }),
      { issued: [file.id] }
    );
  },
});

export const driveFind = registeredTool("tool/drive-find", {
  inputSchema: z.object({
    query: z.string().max(100).default(""),
    maxResults: z.number().int().min(1).max(25).default(10),
    account: accountField,
  }),
  async execute(input, ctx) {
    const files = await onAccount(input.account, () =>
      withConnectedAccount(
        ctx,
        google,
        "files",
        "files.read",
        (stack, access, ctl) =>
          stack.files.list(
            { access, text: input.query, maxResults: input.maxResults },
            ctl
          )
      )
    );
    const shown = files.map((file) => ({
      id: file.id,
      kind: file.kind,
      name: connectorTextShown(file.name, 200),
      link: file.url ?? null,
      modifiedAt: file.modifiedAt ?? null,
    }));
    return asConnectorRead(ctx, JSON.stringify({ files: shown }), {
      issued: files.map(({ id }) => id),
    });
  },
});

export const driveRead = registeredTool("tool/drive-read", {
  inputSchema: z.object({
    fileId: z.string().min(1).max(200),
    maxChars: z.number().int().min(100).max(40_000).default(20_000),
    account: accountField,
  }),
  async execute(input, ctx) {
    const read = await onAccount(input.account, () =>
      withConnectedAccount(
        ctx,
        google,
        "files",
        "files.read",
        (stack, access, ctl) =>
          stack.files.read(
            { access, fileId: input.fileId, maxChars: input.maxChars },
            ctl
          )
      )
    );
    return asConnectorRead(
      ctx,
      JSON.stringify({
        file: {
          id: read.file.id,
          kind: read.file.kind,
          name: connectorTextShown(read.file.name, 200),
          link: read.file.url ?? null,
        },
        text: connectorTextShown(read.text, input.maxChars),
        truncated: read.truncated,
      }),
      { issued: [read.file.id] }
    );
  },
});

/** The file's name as Google has it, for the question, read under the call's own id (CN6). */
async function fileNameOf(
  fileId: string,
  account: string | undefined,
  context: Parameters<typeof withConnectedAccount>[0]
) {
  const read = await onAccount(account, () =>
    withConnectedAccount(
      context,
      google,
      "files",
      "files.read",
      (stack, access, ctl) =>
        stack.files.read({ access, fileId, maxChars: 1 }, ctl)
    )
  );
  return read.file.name.slice(0, 120);
}

const cellSchema = z.union([
  z.string().max(2_000),
  z.number(),
  z.boolean(),
  z.null(),
]);

const rowsSchema = z.object({
  fileId: z.string().min(1).max(200),
  tab: z.string().trim().min(1).max(100).optional(),
  rows: z.array(z.array(cellSchema).min(1).max(40)).min(1).max(200),
  account: accountField,
});

type RowsInput = z.infer<typeof rowsSchema>;

function rowsShown(rows: RowsInput["rows"]) {
  const lines = rows
    .slice(0, 12)
    .map((row) =>
      row.map((cell) => (cell === null ? "" : String(cell))).join(" | ")
    );
  return rows.length > 12
    ? [...lines, `and ${String(rows.length - 12)} more rows`].join("\n")
    : lines.join("\n");
}

export const driveAddRows = registeredTool("tool/drive-add-rows", {
  availableInSubagents: false,
  inputSchema: rowsSchema,
  approval: namedApproval<RowsInput>(
    rowsSchema,
    slotApproval<RowsInput & { readonly where?: string | undefined }>(
      "drive-add-rows",
      {
        always: true,
        ask: (input, notes) =>
          [
            notes,
            `Okay to add ${input.rows.length === 1 ? "this row" : `these ${String(input.rows.length)} rows`} to ${input.where ? `"${input.where}"` : "that Sheet"}${input.tab ? ` (${input.tab})` : ""} in your Google Drive?`,
            rowsShown(input.rows),
          ]
            .filter((part) => part !== "")
            .join("\n\n"),
      }
    ),
    (input, context) => fileNameOf(input.fileId, input.account, context)
  ),
  async execute(input, ctx) {
    const done = await onAccount(input.account, () =>
      withConnectedAccount(
        ctx,
        google,
        "files",
        "files.write",
        (stack, access, ctl) =>
          stack.files.appendRows(
            { access, fileId: input.fileId, tab: input.tab, rows: input.rows },
            ctl
          )
      )
    );
    return { added: done.rows, range: done.range };
  },
});

const textSchema = z.object({
  fileId: z.string().min(1).max(200),
  text: z.string().trim().min(1).max(8_000),
  account: accountField,
});

type TextInput = z.infer<typeof textSchema>;

export const driveAddText = registeredTool("tool/drive-add-text", {
  availableInSubagents: false,
  inputSchema: textSchema,
  approval: namedApproval<TextInput>(
    textSchema,
    slotApproval<TextInput & { readonly where?: string | undefined }>(
      "drive-add-text",
      {
        always: true,
        ask: (input, notes) =>
          [
            notes,
            `Okay to add this to the end of ${input.where ? `"${input.where}"` : "that Doc"} in your Google Drive?`,
            input.text,
          ]
            .filter((part) => part !== "")
            .join("\n\n"),
      }
    ),
    (input, context) => fileNameOf(input.fileId, input.account, context)
  ),
  async execute(input, ctx) {
    await onAccount(input.account, () =>
      withConnectedAccount(
        ctx,
        google,
        "files",
        "files.write",
        (stack, access, ctl) =>
          stack.files.appendText(
            { access, fileId: input.fileId, text: input.text },
            ctl
          )
      )
    );
    return { added: true };
  },
});

export const driveExport = registeredTool("tool/drive-export", {
  availableInSubagents: false,
  inputSchema: z.object({
    fileId: z.string().min(1).max(200),
    account: accountField,
  }),
  async execute(input, ctx) {
    const turn = turnAttributes(ctx.session.auth);
    if (!turn)
      return {
        sent: false,
        note: "This only works in a conversation with the person.",
      };
    const whole = await onAccount(input.account, () =>
      withConnectedAccount(
        ctx,
        google,
        "files",
        "files.read",
        (stack, access, ctl) =>
          stack.files.exportFile({ access, fileId: input.fileId }, ctl)
      )
    );
    const { stack, ctl } = await turnStack(ctx);
    const userId = await conversationUserId(db, turn.conversationId);
    if (!userId)
      return {
        sent: false,
        note: "This only works in a conversation with the person.",
      };
    const format = whole.name.split(".").at(-1) ?? "xlsx";
    const out = {
      name: whole.name,
      mediaType: whole.mediaType,
      bytes: whole.bytes,
    };
    const kept = await keepMadeFile({
      stack,
      ctl: ctl(ctx.abortSignal),
      conversationId: turn.conversationId,
      userId,
      market: turn.market,
      kind: "document",
      file: { ...out, format },
      title: whole.name,
    });
    const outcome = await sendMadeFile({
      stack,
      ctl: ctl(ctx.abortSignal),
      conversation: turn.conversation,
      file: out,
      kept,
      caption: `A copy of "${connectorTextShown(whole.file.name, 120)}" from your Google Drive. Your Google file stays as it was.`,
      idempotencyKey: `${turn.turnKey}:drive-export:${ctx.callId}`,
      // A copy of their own Drive file, asked for here: never put back in their store (DFO1).
      toStore: false,
    }).catch((cause: unknown) => {
      logFailure("drive export send", cause);
      return undefined;
    });
    const sent = outcome?.mode === "native" || outcome?.mode === "degraded";
    return {
      sent,
      name: whole.name,
      note: sent
        ? "The copy is with them. Work on it as they asked; drive-make can save the result back as a new Google file."
        : "That copy could not be sent here. Say so in a line.",
    };
  },
});

/** What each tool needs our client to be able to ask Google for (`drive.file`, WA2). */
const abilityOf = {
  "drive-add-rows": "files.write",
  "drive-add-text": "files.write",
  "drive-export": "files.read",
  "drive-find": "files.read",
  "drive-make": "files.write",
  "drive-read": "files.read",
} satisfies Readonly<Record<string, ConnectorAbility>>;

/**
 * Off for everyone while `drive.file` cannot be asked for, since every call would only say so, and
 * back by itself once the founders add it (TOOL-OFFER.a); in a chat, only with Google connected
 * (TOOL-OFFER.b).
 */
export default defineDynamic(async (context) => {
  const unaskable = await unaskableAbilities(context, google);
  return resolveConnectedTools(context, [google], {
    interactive: askableTools(
      {
        "drive-add-rows": driveAddRows,
        "drive-add-text": driveAddText,
        "drive-export": driveExport,
        "drive-find": driveFind,
        "drive-make": driveMake,
        "drive-read": driveRead,
      },
      abilityOf,
      unaskable
    ),
    "scheduled-worker": askableTools(
      {
        "drive-find": driveFind,
        "drive-read": driveRead,
      },
      abilityOf,
      unaskable
    ),
    // A connector job's worker reads the files they picked and writes nothing (OWN12).
    "task-worker": askableTools(
      {
        "drive-find": driveFind,
        "drive-read": driveRead,
      },
      abilityOf,
      unaskable
    ),
  });
});
