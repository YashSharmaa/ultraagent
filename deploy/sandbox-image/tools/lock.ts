/**
 * image.lock.json: what was built from which inputs, and what its gates found
 * (decision HX50). Every input's hash is recorded, so a change to any of them
 * without a rebuild fails `pnpm check`, and the digest the runner pins always
 * names an image built from what the repository holds.
 */
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileSha256, treeSha256 } from "./hashes.ts";
import {
  files,
  imageFolder,
  lockSchema,
  readJson,
  type ImageLock,
} from "./spec.ts";

const file = (name: string) => fileSha256(path.join(imageFolder, name));

/** The files and folders the image is built from, each with its hash. */
export function currentInputs(skillsFolder: string) {
  return {
    "image.json": file("image.json"),
    Dockerfile: file("Dockerfile"),
    "requirements.lock": file("requirements.lock"),
    "apt-packages.txt": file("apt-packages.txt"),
    "node/package.json": file("node/package.json"),
    "node/package-lock.json": file("node/package-lock.json"),
    "rootfs/": treeSha256(path.join(imageFolder, "rootfs")),
    "python/": treeSha256(path.join(imageFolder, "python")),
    "skills/": treeSha256(skillsFolder),
  };
}

export function readLock(): ImageLock | undefined {
  return existsSync(files.lock) ? readJson(files.lock, lockSchema) : undefined;
}

export function writeLock(lock: ImageLock) {
  writeFileSync(
    files.lock,
    `${JSON.stringify(lockSchema.parse(lock), null, 2)}\n`
  );
}

/** Inputs whose hash differs from the lock's, by name. */
export function staleInputs(
  lock: ImageLock,
  inputs: Readonly<Record<string, string>>
) {
  const names = new Set([...Object.keys(lock.inputs), ...Object.keys(inputs)]);
  return [...names]
    .filter((name) => lock.inputs[name] !== inputs[name])
    .toSorted();
}
