/**
 * Bundles: heavy optional assets kept out of the image (SR19, decision HX53).
 * Each file is fetched once, checked against bundles/bundles.json's sha256,
 * and packed into a tar with every date set to the image's SOURCE_DATE_EPOCH,
 * owner 0 and mode 0644, in name order, so the same files always make the same
 * tar. The runner keeps it unpacked in its node cache, checks the tar's sha256
 * against image.lock.json, and mounts it read-only at the bundle's mountAt.
 */
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  statSync,
  writeSync,
} from "node:fs";
import path from "node:path";
import { fileSha256 } from "./hashes.ts";
import type { Bundles } from "./spec.ts";

type ReadyBundle = Extract<Bundles["bundles"][string], { status: "ready" }>;
type BundleFile = ReadyBundle["files"][number];

const octal = (value: number, length: number) =>
  `${value.toString(8).padStart(length - 1, "0")}\0`;

/** Streams one file to disk, hashing as it goes; keeps it only when the sha256 matches. */
async function download(file: BundleFile, target: string) {
  const response = await fetch(file.url, { redirect: "follow" });
  const reader = response.body?.getReader();
  if (!response.ok || !reader)
    throw new Error(`${file.url} answered ${String(response.status)}`);
  const handle = openSync(`${target}.part`, "w");
  const digest = createHash("sha256");
  try {
    /* oxlint-disable eslint/no-await-in-loop -- A body is read one chunk at a time. */
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      digest.update(value);
      writeSync(handle, value);
    }
    /* oxlint-enable eslint/no-await-in-loop */
  } finally {
    closeSync(handle);
  }
  const got = digest.digest("hex");
  if (got !== file.sha256)
    throw new Error(`${file.path}: sha256 ${got}, expected ${file.sha256}`);
  renameSync(`${target}.part`, target);
}

/** A ustar header for one regular file at the bundle's root. */
function header(name: string, size: number, mtime: number) {
  const block = Buffer.alloc(512, 0);
  const put = (text: string, at: number, length: number) =>
    block.write(text, at, length, "ascii");
  put(name, 0, 100);
  put(octal(0o644, 8), 100, 8);
  put(octal(0, 8), 108, 8);
  put(octal(0, 8), 116, 8);
  put(octal(size, 12), 124, 12);
  put(octal(mtime, 12), 136, 12);
  put("        ", 148, 8);
  put("0", 156, 1);
  put("ustar\0", 257, 6);
  put("00", 263, 2);
  const sum = block.reduce((total, byte) => total + byte, 0);
  put(`${octal(sum, 7)} `, 148, 8);
  return block;
}

export async function packBundle(
  name: string,
  bundle: ReadyBundle,
  out: string,
  mtime: number
) {
  const folder = path.join(out, name);
  mkdirSync(folder, { recursive: true });
  await Promise.all(
    bundle.files
      .filter((file) => {
        const target = path.join(folder, file.path);
        return !(existsSync(target) && fileSha256(target) === file.sha256);
      })
      .map((file) => download(file, path.join(folder, file.path)))
  );

  const tarPath = path.join(out, `${name}.tar`);
  const tar = openSync(tarPath, "w");
  const digest = createHash("sha256");
  const write = (bytes: Buffer) => {
    digest.update(bytes);
    writeSync(tar, bytes);
  };
  const chunk = Buffer.alloc(1 << 20);
  try {
    for (const file of bundle.files.toSorted((a, b) =>
      a.path.localeCompare(b.path)
    )) {
      const source = path.join(folder, file.path);
      const size = statSync(source).size;
      write(header(file.path, size, mtime));
      const handle = openSync(source, "r");
      try {
        for (
          let read = readSync(handle, chunk);
          read > 0;
          read = readSync(handle, chunk)
        ) {
          write(chunk.subarray(0, read));
        }
      } finally {
        closeSync(handle);
      }
      const pad = (512 - (size % 512)) % 512;
      if (pad) write(Buffer.alloc(pad, 0));
    }
    write(Buffer.alloc(1024, 0));
  } finally {
    closeSync(tar);
  }
  return {
    tarPath,
    tarSha256: digest.digest("hex"),
    bytes: statSync(tarPath).size,
    files: bundle.files.length,
  };
}
