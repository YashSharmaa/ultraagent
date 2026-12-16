import { defineSandbox } from "eve/sandbox";
import { BlobSandbox } from "./lib/media/blob-sandbox";

/**
 * Attachments on any host, with no Docker: every session's files live in the market's
 * blob store. See `lib/media/blob-sandbox.ts`, and the framework's own build step records
 * this choice, so it applies wherever the output runs.
 */
export const environment = BlobSandbox.environment();

export default defineSandbox(() => environment.open());
