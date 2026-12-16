/**
 * Their OneDrive and SharePoint files, read only, for a job's worker (decision OWN68, Microsoft
 * parity with Google Drive's `drive-find` and `drive-read`, OWN12): the Office files our app made
 * in their drive, newest first, by words in the name, and one file's words by its id. Through our
 * own Microsoft grant's `Files.ReadWrite`, which the founders add to the Entra app and name in
 * `MICROSOFT_OAUTH_ADDED_SCOPES` first (GRF6), and only while `fileStores.microsoftFiles` is on, as
 * every Microsoft file is. Nothing is written. What it reads is other people's words: data.
 */
import { z } from "zod";
import { fileStores } from "@config/settings";
import type { ConnectorAbility } from "@core/ports/connector";
import { connectorTextShown } from "@core/safety/connector-text";
import { withConnectedAccount } from "@agent/lib/google-workspace/client";
import { asConnectorRead } from "@agent/lib/google-workspace/read";
import { toolWords } from "@agent/lib/registry/define";
import { defineDynamic, registeredTool } from "@agent/lib/tools/define";
import {
  askableTools,
  resolveConnectedTools,
  unaskableAbilities,
} from "@agent/lib/tool-scope";

const microsoft = "microsoft" as const;
const findWords = toolWords("tool/onedrive-find");
const readWords = toolWords("tool/onedrive-read");

export const onedriveFind = registeredTool("tool/onedrive-find", {
  inputSchema: z.object({
    query: z
      .string()
      .max(100)
      .default("")
      .describe(findWords.parameter("query")),
    maxResults: z.number().int().min(1).max(25).default(10),
  }),
  async execute(input, ctx) {
    const files = await withConnectedAccount(
      ctx,
      microsoft,
      "files",
      "files.read",
      (stack, access, ctl) =>
        stack.files.list(
          { access, text: input.query, maxResults: input.maxResults },
          ctl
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

export const onedriveRead = registeredTool("tool/onedrive-read", {
  inputSchema: z.object({
    fileId: z.string().min(1).max(200).describe(readWords.parameter("fileId")),
    maxChars: z.number().int().min(100).max(40_000).default(20_000),
  }),
  async execute(input, ctx) {
    const read = await withConnectedAccount(
      ctx,
      microsoft,
      "files",
      "files.read",
      (stack, access, ctl) =>
        stack.files.read(
          { access, fileId: input.fileId, maxChars: input.maxChars },
          ctl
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

/** What each tool needs our Microsoft client to be able to ask for (`Files.ReadWrite`, GRF6). */
const abilityOf = {
  "onedrive-find": "files.read",
  "onedrive-read": "files.read",
} satisfies Readonly<Record<string, ConnectorAbility>>;

/**
 * A job's worker alone, with a Microsoft account here, while Microsoft files are on and their scope
 * can be asked for (TOOL-OFFER.a, TOOL-OFFER.b); off for everyone otherwise.
 */
export default defineDynamic(async (context) => {
  if (!fileStores.microsoftFiles) return null;
  const unaskable = await unaskableAbilities(context, microsoft);
  return resolveConnectedTools(context, [microsoft], {
    "task-worker": askableTools(
      { "onedrive-find": onedriveFind, "onedrive-read": onedriveRead },
      abilityOf,
      unaskable
    ),
  });
});
