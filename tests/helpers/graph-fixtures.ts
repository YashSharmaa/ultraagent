/**
 * Adapted from microsoft-graph-docs (MIT, code samples), changed for recorded test fixtures: the
 * shared-item, upload-session and small-upload examples are as written, and `driveItem` and
 * `childrenContext` are our own `@odata.context` lines for the fake's drive.
 *
 * Microsoft Graph's own example responses, copied from its v1.0 reference pages (retrieved
 * 2026-11-15) as recorded fixtures: no live Graph call is made anywhere in the tests. The fake in
 * `fake-microsoft-graph.ts` fills them in per file, and the adapter's contract test also parses
 * each one exactly as written.
 *
 * - `sharedDriveItem`: "Access shared items", Example (single file), the response.
 * - `uploadSession`, `uploadProgress`, `uploadDone`, `nameAlreadyExists`: "driveItem:
 *   createUploadSession", Examples 1 to 3 and Error responses.
 * - `smallUploadDone`: "Upload small files", Example 1, the response.
 */
export const graphFixtures = {
  driveItem: {
    "@odata.context":
      "https://graph.microsoft.com/v1.0/$metadata#drives('8f1b2c3d4e5f6a7b')/items/$entity",
    createdDateTime: "2026-11-15T09:00:00Z",
  },
  childrenContext:
    "https://graph.microsoft.com/v1.0/$metadata#drives('8f1b2c3d4e5f6a7b')/items('8F1B2C3D4E5F6A7B%21approot')/children",
  sharedDriveItem: {
    id: "9FFFDB3C-5B87-4062-9606-1B008CA88E44",
    name: "contoso project.docx",
    eTag: "2246BD2D-7811-4660-BD0F-1CF36133677B,1",
    file: {},
    size: 109112,
  },
  uploadSession: {
    uploadUrl: "https://sn3302.up.1drv.com/up/fe6987415ace7X4e1eF866337",
    expirationDateTime: "2015-01-29T09:21:55.523Z",
  },
  uploadProgress: {
    expirationDateTime: "2015-01-29T09:21:55.523Z",
    nextExpectedRanges: ["26-"],
  },
  uploadDone: {
    id: "912310013A123",
    name: "largefile.vhd",
    size: 128,
    file: {},
  },
  smallUploadDone: {
    id: "0123456789abc",
    name: "FileB.txt",
    size: 35,
    file: {},
  },
  nameAlreadyExists: {
    error: {
      code: "nameAlreadyExists",
      message:
        "Another file exists with the same name as the uploaded session. You can redirect the upload session to use a new filename by calling PUT with the new metadata and @microsoft.graph.sourceUrl attribute.",
    },
  },
} as const;
