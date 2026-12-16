/**
 * The shapes of every file the image's build and gate read or write (decisions
 * HX11, HX50 to HX58). One schema per file, here, so the build script, the
 * gate, the tests and the runner's adapter read the same thing.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

/** This folder: deploy/sandbox-image. */
export const imageFolder = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);

const sha256 = z.string().regex(/^[0-9a-f]{64}$/u);
const platform = z.enum(["linux/amd64", "linux/arm64"]);

export const imageSpecSchema = z.object({
  schema: z.literal(1),
  description: z.string(),
  name: z.string().min(1),
  platforms: z.array(platform).min(1),
  base: z.object({
    image: z.string().regex(/^[\w./-]+:[\w.-]+$/u),
    digest: z.string().regex(/^sha256:[0-9a-f]{64}$/u),
  }),
  debianSnapshot: z.string().regex(/^\d{8}T\d{6}Z$/u),
  sourceDateEpoch: z.number().int().positive(),
  python: z.string().regex(/^3\.\d+$/u),
  ffmpeg: z.object({
    version: z.string(),
    release: z.string(),
    variant: z.literal("lgpl-shared"),
    licence: z.string(),
    assets: z.record(platform, z.object({ file: z.string(), sha256 })),
  }),
  budget: z.object({
    uncompressedMiB: z.number().positive(),
    compressedMiB: z.number().positive(),
    note: z.string(),
  }),
  user: z.object({
    uid: z.number().int(),
    gid: z.number().int(),
    home: z.string(),
  }),
  paths: z.object({
    workspace: z.string(),
    skills: z.string(),
    bundles: z.string(),
    venv: z.string(),
    manifest: z.string(),
    sbom: z.string(),
  }),
});
export type ImageSpec = z.infer<typeof imageSpecSchema>;

/**
 * How a licence is treated. `allowed` is AGENTS.md's own list. `permissive` is
 * permissive but not literally on it, and `copyleft` is a separate, unmodified
 * program or library aggregated in the image: both wait on counsel's signature
 * before any market above `internal`. `never` blocks at every status.
 */
const licenceClassSchema = z.enum([
  "allowed",
  "permissive",
  "copyleft",
  "never",
]);

export const componentKindSchema = z.enum([
  "debian-package",
  "python-package",
  "vendored-library",
  "npm-package",
  "binary",
  "skills",
  "ours",
  "adapted",
]);

const reviewedReading = z.object({
  /** The licence as a person read it from the files named here. */
  licence: z.string().min(1),
  evidence: z.string().min(1),
  /** Licence files and the sha256 of the text that was read; a new text blocks until re-read. */
  licenceFiles: z.record(z.string(), sha256).optional(),
  /** A copyleft library a program in the machine may import, named for counsel. */
  copyleftAccepted: z.string().min(1).optional(),
});

export const allowlistSchema = z.object({
  schema: z.literal(1),
  description: z.string(),
  licences: z.record(
    z.string(),
    z.object({ class: licenceClassSchema, note: z.string().optional() })
  ),
  /** The kinds whose copyleft licences count as aggregation (a separate program or library). */
  aggregationKinds: z.array(componentKindSchema),
  /** Readings that replace what the SBOM says, keyed `<kind>:<name>`. */
  components: z.record(z.string(), reviewedReading),
  /** Native libraries wheels vendor, by the start of their file name. */
  vendoredLibraries: z.array(
    z.object({
      prefix: z.string().min(3),
      licence: z.string().min(1),
      evidence: z.string().min(1),
    })
  ),
  /** Components that never ship, whatever their licence, keyed `<kind>:<name>` (`*` ends a prefix). */
  never: z.array(
    z.object({
      component: z.string().regex(/^[a-z-]+:[\w.+*-]+$/u),
      reason: z.string().min(1),
      instead: z.string().min(1),
    })
  ),
});
export type Allowlist = z.infer<typeof allowlistSchema>;

export const signersSchema = z.object({
  schema: z.literal(1),
  description: z.string(),
  signers: z.array(
    z.object({
      id: z.string().min(1),
      name: z.string().min(1),
      role: z.literal("counsel"),
      /** An Ed25519 public key, PEM (SubjectPublicKeyInfo). */
      publicKey: z.string().includes("BEGIN PUBLIC KEY"),
    })
  ),
});
export type Signers = z.infer<typeof signersSchema>;

export const signatureSchema = z.object({
  schema: z.literal(1),
  signer: z.string().min(1),
  allowlistSha256: sha256,
  /** Ed25519 over the allow-list file's exact bytes, base64. */
  signature: z.string().min(1),
  signedAt: z.string().min(1),
});
export type AllowlistSignature = z.infer<typeof signatureSchema>;

/** The subset of CycloneDX 1.6 the image's own SBOM writer emits. */
export const sbomSchema = z.object({
  bomFormat: z.literal("CycloneDX"),
  specVersion: z.string(),
  components: z.array(
    z.object({
      "bom-ref": z.string(),
      name: z.string(),
      version: z.string().optional(),
      purl: z.string().optional(),
      licenses: z.array(z.object({ expression: z.string() })).min(1),
      properties: z.array(z.object({ name: z.string(), value: z.string() })),
    })
  ),
});
export type Sbom = z.infer<typeof sbomSchema>;
export type SbomComponent = Sbom["components"][number];

export const selfcheckSchema = z.object({
  status: z.enum(["ok", "failed"]),
  checks: z.array(
    z.object({
      name: z.string(),
      outcome: z.enum(["ok", "failed", "skipped"]),
      ms: z.number(),
      detail: z.string().optional(),
    })
  ),
  versions: z.record(z.string(), z.string()).optional(),
});

export const bundlesSchema = z.object({
  schema: z.literal(1),
  description: z.string(),
  bundles: z.record(
    z.string(),
    z.discriminatedUnion("status", [
      z.object({
        status: z.literal("ready"),
        description: z.string(),
        mountAt: z.string().startsWith("/opt/sandbox/bundles/"),
        files: z.array(
          z.object({
            path: z.string().regex(/^[\w.-]+$/u),
            url: z.url(),
            sha256,
            bytes: z.number().int().positive(),
            licence: z.string(),
            evidence: z.string(),
          })
        ),
      }),
      z.object({
        status: z.literal("held"),
        description: z.string(),
        reason: z.string(),
      }),
    ])
  ),
});
export type Bundles = z.infer<typeof bundlesSchema>;

const builtPlatform = z.object({
  state: z.literal("built"),
  imageId: z.string().regex(/^(sha256:)?[0-9a-f]{64}$/u),
  engine: z.enum(["docker", "podman"]),
  builtOn: z.string(),
  uncompressedBytes: z.number().int().positive(),
  compressedBytes: z.number().int().positive(),
  /** Over the SBOM's parsed content (`jsonSha256`), so re-indenting the stored copy keeps it. */
  sbomSha256: sha256,
  components: z.record(z.string(), z.number().int()),
  licenceGate: z.object({
    stage: z.literal("internal"),
    allowlistSigned: z.boolean(),
    awaitingCounsel: z.array(z.string()),
  }),
  ffmpeg: z.object({
    version: z.string(),
    gplFree: z.literal(true),
    licence: z.string(),
  }),
  selfcheck: z.object({
    passed: z.number().int(),
    skipped: z.array(z.string()),
    runtime: z.string(),
  }),
  reproducible: z.union([
    z.object({ checked: z.literal(false), reason: z.string() }),
    z.object({
      checked: z.literal(true),
      firstImageId: z.string(),
      secondImageId: z.string(),
    }),
  ]),
});

export const lockSchema = z.object({
  schema: z.literal(1),
  description: z.string(),
  inputs: z.record(z.string(), sha256),
  // Partial: a platform not yet built is simply absent, or waiting with a reason.
  platforms: z.partialRecord(
    platform,
    z.union([
      builtPlatform,
      z.object({ state: z.literal("waiting"), reason: z.string() }),
    ])
  ),
  bundles: z.record(
    z.string(),
    z.object({
      tarSha256: sha256,
      bytes: z.number().int().positive(),
      files: z.number().int(),
    })
  ),
});
export type ImageLock = z.infer<typeof lockSchema>;
export type BuiltPlatform = z.infer<typeof builtPlatform>;

export function readJson<T>(file: string, schema: z.ZodType<T>): T {
  return schema.parse(JSON.parse(readFileSync(file, "utf8")));
}

export const files = {
  spec: path.join(imageFolder, "image.json"),
  allowlist: path.join(imageFolder, "licence/allowlist.json"),
  signers: path.join(imageFolder, "licence/signers.json"),
  signature: path.join(imageFolder, "licence/allowlist.sig.json"),
  bundles: path.join(imageFolder, "bundles/bundles.json"),
  lock: path.join(imageFolder, "image.lock.json"),
  sbomFor: (p: string) =>
    path.join(imageFolder, "sbom", `${p.replace("/", "-")}.cdx.json`),
} as const;
