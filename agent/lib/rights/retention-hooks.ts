/**
 * What the schedule needs from this layer: how to end a session, how to reach what a browser
 * worker left at a vendor, and whose files a legal hold keeps, a code workspace's included. `compose/` wires and names no
 * channel, so these come from here, once for the nightly schedule and once for its route.
 */
import type { SessionEnder } from "@compose/production";
import { db } from "@db";
import { heldAttachmentOwners } from "@db/services/retention";
import { attachmentPrefixOf } from "@agent/lib/media/blob-sandbox";
import { uploadPrefixOf } from "@agent/lib/media/uploads";
import { workspacePrefixesOf } from "@agent/lib/compute/snapshot";
import { deleteBrowserImages } from "@agent/subagents/browser-agent/lib/vendor-erasure";

/**
 * Every prefix a legal hold keeps: a held chat's uploads, its sessions' attachments, and its code
 * workspace's sealed copies and kept originals. The schedule skips them, and the reaper writes
 * them onto themselves before the bucket's own rule could take them (HX64; finding 146).
 */
export async function heldFilePrefixes() {
  const owners = await heldAttachmentOwners(db);
  return [
    ...owners.conversations.map((id) => uploadPrefixOf(id)),
    ...owners.sessions.map((id) => attachmentPrefixOf(id)),
    ...owners.conversations.flatMap((id) => workspacePrefixesOf(id)),
  ];
}

export function retentionHooks(endSession: SessionEnder) {
  return {
    endSession,
    deleteBrowserImages: (paths: readonly string[]) =>
      deleteBrowserImages(paths, AbortSignal.timeout(60_000)),
    heldAttachmentPrefixes: heldFilePrefixes,
  };
}
