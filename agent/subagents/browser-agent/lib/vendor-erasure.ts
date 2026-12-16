/**
 * What a browser worker leaves outside this database: the profile at the vendor, and the images
 * it captured. A deletion and the schedule both come here. Taking a person's data back out of a
 * vendor is not using that vendor, so no market's gate stands in front of this, unlike every
 * other call in this folder, and a kill switch does not stop it. All it sends is what to delete.
 */
import { createHash } from "node:crypto";
import Kernel, { NotFoundError } from "@onkernel/sdk";
import { del } from "@vercel/blob";
import { env } from "@shared/environment";

/** What this deployment calls a workspace's profile at the vendor. It names nobody. */
export function kernelProfileNameForWorkspace(workspaceId: string) {
  return `agent-${createHash("sha256")
    .update(`kernel-profile\0${workspaceId}`)
    .digest("hex")
    .slice(0, 40)}`;
}

function imagesCanBeReached() {
  return Boolean(env.BLOB_STORE_ID ?? env.BLOB_READ_WRITE_TOKEN);
}

/** Images past their time. Whatever is already gone is simply not there, which is no failure. */
export async function deleteBrowserImages(
  paths: readonly string[],
  signal: AbortSignal
) {
  if (paths.length === 0) return;
  if (!imagesCanBeReached()) {
    throw new Error("Browser image storage is not configured here.");
  }
  await del([...paths], { abortSignal: signal });
}

async function deleteProfile(
  workspaceId: string,
  signal: AbortSignal,
  kernelListed: boolean | undefined
) {
  if (!env.KERNEL_API_KEY) {
    // A market whose stack never lists the hosted browser, with no key to reach it, made no
    // profile there to take back (finding 72). Listed, or not known, a missing key is a failure.
    if (kernelListed === false) return;
    throw new Error("The browser vendor is not configured here.");
  }
  await new Kernel({ apiKey: env.KERNEL_API_KEY }).profiles
    .delete(kernelProfileNameForWorkspace(workspaceId), { signal })
    .catch((cause: unknown) => {
      if (!(cause instanceof NotFoundError)) throw cause;
    });
}

/** Both of them, each on its own, so one that fails is named and the other still goes. */
export async function eraseBrowserVendorData(input: {
  readonly workspaceId: string;
  readonly hadSessions: boolean;
  readonly imagePaths: readonly string[];
  /** Whether the market's stack lists the hosted browser: left out, it may have. */
  readonly kernelListed?: boolean | undefined;
  readonly signal: AbortSignal;
}) {
  const failed: string[] = [];
  await deleteBrowserImages(input.imagePaths, input.signal).catch(() => {
    failed.push("browser images");
  });
  if (input.hadSessions) {
    await deleteProfile(
      input.workspaceId,
      input.signal,
      input.kernelListed
    ).catch(() => {
      failed.push("browser profile");
    });
  }
  return { failed };
}
