/**
 * Memory search's and local OCR's models, fetched and served on this machine (MS; MX1, MX13).
 *
 *   pnpm exec tsx scripts/local-models/serve.ts --dir <models folder> --fetch
 *   pnpm exec tsx scripts/local-models/serve.ts --dir <models folder> [--embed 61501]
 *       [--rerank 61502] [--ocr 61504] [--ocr-table 61503]
 *
 * `--fetch` downloads each file at a pinned revision and checks its SHA-256, into the folder
 * given, which must be outside the repository: weights are never committed. Serving starts one
 * `llama-server` (llama.cpp, MIT; `brew install llama.cpp`) a model on 127.0.0.1 only, with no
 * slot save path and no prompt logging, so nothing a person sent is kept. Then set
 * `MEMORY_EMBED_URL`, `MEMORY_RERANK_URL`, `OCR_LOCAL_URL` (PaddleOCR-VL, for pages) and
 * `OCR_LOCAL_TABLE_URL` (GLM-OCR, for tables; MX15) to the addresses it prints.
 *
 *   pnpm exec tsx scripts/local-models/serve.ts --check [--embed ...] [--rerank ...] ...
 *
 * `--check` asks each server's `/health` on 127.0.0.1 and exits 0 only when every one answers, so
 * a watchdog can keep the host running (WMS11): on exit 1 it stops the old host and starts this
 * script again. While it is down the app reads memory and pictures exactly as it did before.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, renameSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";

interface Weight {
  readonly repo: string;
  readonly revision: string;
  readonly file: string;
  /** Recorded on 2026-11-14 from the files fetched at that revision. */
  readonly sha256: string;
}

const weights = {
  embed: {
    repo: "Qwen/Qwen3-Embedding-0.6B-GGUF",
    revision: "370f27d7550e0def9b39c1f16d3fbaa13aa67728",
    file: "Qwen3-Embedding-0.6B-Q8_0.gguf",
    sha256: "06507c7b42688469c4e7298b0a1e16deff06caf291cf0a5b278c308249c3e439",
  },
  rerank: {
    repo: "ggml-org/Qwen3-Reranker-0.6B-Q8_0-GGUF",
    revision: "a02f48bb4f057028298c21fa033da2b30d7742d5",
    file: "qwen3-reranker-0.6b-q8_0.gguf",
    sha256: "22c9979ce4fbcdc5acdc310c6641c32797eff1aa980b8f7a2db8a8ea23429a48",
  },
  paddle: {
    repo: "PaddlePaddle/PaddleOCR-VL-1.6-GGUF",
    revision: "511b09642bb324401f15f97cc23bc67e8f0a291d",
    file: "PaddleOCR-VL-1.6-GGUF.gguf",
    sha256: "f3ae46ec885050acf4b3d31944431e1fd90d50664fb09126af4a3c050ba14ee8",
  },
  paddleProjector: {
    repo: "PaddlePaddle/PaddleOCR-VL-1.6-GGUF",
    revision: "511b09642bb324401f15f97cc23bc67e8f0a291d",
    file: "PaddleOCR-VL-1.6-GGUF-mmproj.gguf",
    sha256: "204d757d7610d9b3faab10d506d69e5b244e32bf765e2bab2d0167e65e0a058a",
  },
  glm: {
    repo: "ggml-org/GLM-OCR-GGUF",
    revision: "65a42de1148dbed2297e922b5dbc7d9b70c36578",
    file: "GLM-OCR-Q8_0.gguf",
    sha256: "45bc244a6446aff850521dc41f18bc8d7105ad5f0c2c8c28af04e7cc4f4d50b1",
  },
  glmProjector: {
    repo: "ggml-org/GLM-OCR-GGUF",
    revision: "65a42de1148dbed2297e922b5dbc7d9b70c36578",
    file: "mmproj-GLM-OCR-Q8_0.gguf",
    sha256: "9c4b58e33e316ed142eb5dcb41abec3844d3e6e5dc361ffb782c3fa9d175141f",
  },
} as const satisfies Record<string, Weight>;

const { values } = parseArgs({
  options: {
    dir: { type: "string" },
    fetch: { type: "boolean", default: false },
    embed: { type: "string", default: "61501" },
    rerank: { type: "string", default: "61502" },
    ocr: { type: "string", default: "61504" },
    "ocr-table": { type: "string", default: "61503" },
    check: { type: "boolean", default: false },
  },
});

/** Every server answers its health route, or the exit code says which did not. */
async function checkAll() {
  const ports = {
    embed: values.embed,
    rerank: values.rerank,
    ocr: values.ocr,
    "ocr-table": values["ocr-table"],
  };
  const down = (
    await Promise.all(
      Object.entries(ports).map(async ([label, port]) => {
        try {
          const response = await fetch(`http://127.0.0.1:${port}/health`, {
            signal: AbortSignal.timeout(3000),
          });
          return response.ok ? [] : [label];
        } catch {
          return [label];
        }
      })
    )
  ).flat();
  process.stdout.write(
    down.length === 0 ? "ok\n" : `down: ${down.join(", ")}\n`
  );
  process.exit(down.length === 0 ? 0 : 1);
}
if (values.check) await checkAll();

const dir = values.dir;
if (dir === undefined) throw new Error("--dir names the models folder.");
const repository = path.resolve(import.meta.dirname, "../..");
if (path.resolve(dir).startsWith(`${repository}${path.sep}`)) {
  throw new Error(
    "Keep the weights outside the repository: they are never committed."
  );
}

async function sha256Of(file: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) {
    if (chunk instanceof Buffer) hash.update(chunk);
  }
  return hash.digest("hex");
}

async function fetchWeight(weight: Weight) {
  const target = path.join(dir ?? "", weight.file);
  if (!existsSync(target)) {
    const url = `https://huggingface.co/${weight.repo}/resolve/${weight.revision}/${weight.file}`;
    const response = await fetch(url);
    if (!response.ok)
      throw new Error(`${weight.file}: ${String(response.status)}`);
    await writeFile(
      `${target}.part`,
      Buffer.from(await response.arrayBuffer())
    );
    renameSync(`${target}.part`, target);
  }
  if ((await sha256Of(target)) !== weight.sha256) {
    throw new Error(`${weight.file} does not match its recorded SHA-256.`);
  }
  process.stdout.write(`ok ${weight.file}\n`);
}

function serve(label: string, port: string, args: readonly string[]) {
  const child = spawn(
    "llama-server",
    ["--host", "127.0.0.1", "--port", port, ...args],
    { stdio: ["ignore", "ignore", "inherit"] }
  );
  process.stdout.write(`${label}: http://127.0.0.1:${port}\n`);
  return child;
}

mkdirSync(dir, { recursive: true });
if (values.fetch) {
  // One download at a time: each is up to a gigabyte, and a failure names its file.
  /* oxlint-disable-next-line eslint/no-await-in-loop -- one gigabyte file at a time */
  for (const weight of Object.values(weights)) await fetchWeight(weight);
} else {
  const at = (weight: Weight) => path.join(dir, weight.file);
  const children = [
    serve("MEMORY_EMBED_URL", values.embed, [
      "-m",
      at(weights.embed),
      "--embedding",
      "--pooling",
      "last",
      "-c",
      "8192",
      "-ub",
      "8192",
      "-b",
      "8192",
    ]),
    serve("MEMORY_RERANK_URL", values.rerank, [
      "-m",
      at(weights.rerank),
      "--reranking",
      "-c",
      "8192",
      "-ub",
      "8192",
      "-b",
      "8192",
    ]),
    serve("OCR_LOCAL_URL", values.ocr, [
      "-m",
      at(weights.paddle),
      "--mmproj",
      at(weights.paddleProjector),
      "-c",
      "16384",
      "--temp",
      "0",
    ]),
    serve("OCR_LOCAL_TABLE_URL", values["ocr-table"], [
      "-m",
      at(weights.glm),
      "--mmproj",
      at(weights.glmProjector),
      "-c",
      "16384",
      "--temp",
      "0",
    ]),
  ];
  const stop = () => {
    for (const child of children) child.kill("SIGTERM");
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
