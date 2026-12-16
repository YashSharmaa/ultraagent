/**
 * The adapter against a real S3-compatible server, for what a fake of our own can only
 * assume. It costs nothing, but it needs a server, so it runs only when pointed at one:
 *
 *   LIVE=1 BLOB_S3_ENDPOINT=... BLOB_S3_BUCKET=... BLOB_S3_REGION=... \
 *     BLOB_S3_ACCESS_KEY_ID=... BLOB_S3_SECRET_ACCESS_KEY=... \
 *     pnpm exec vitest run adapters/blob/s3-compatible/tests/live.test.ts
 *
 * Use a scratch bucket. Everything it writes is under prefixes it removes afterwards.
 */
import { afterAll, describe, expect, it } from "vitest";
import { describeBlobBehaviour } from "@tests/helpers/blob-behaviour";
import type { Ctl } from "@core/ports/common";
import { s3CompatibleDefinition } from "../definition";

/* oxlint-disable eslint/no-restricted-properties, turbo/no-undeclared-env-vars -- A live test is pointed at its server from the shell that runs it. */
const {
  LIVE,
  BLOB_S3_ENDPOINT,
  BLOB_S3_BUCKET,
  BLOB_S3_REGION,
  BLOB_S3_ACCESS_KEY_ID,
  BLOB_S3_SECRET_ACCESS_KEY,
} = process.env;
/* oxlint-enable eslint/no-restricted-properties, turbo/no-undeclared-env-vars */
const enabled = LIVE === "1" && Boolean(BLOB_S3_ENDPOINT);

const ctl: Ctl = { market: "dev", signal: new AbortController().signal };

function realStore() {
  return s3CompatibleDefinition.create({
    env: {
      BLOB_S3_ENDPOINT,
      BLOB_S3_BUCKET,
      BLOB_S3_REGION,
      BLOB_S3_ACCESS_KEY_ID,
      BLOB_S3_SECRET_ACCESS_KEY,
    },
    fetch,
    now: Date.now,
    routeFor: () => ({ model: "unused" }),
  });
}

if (enabled) {
  describeBlobBehaviour("a real S3-compatible server", realStore);
}

describe.skipIf(!enabled)("a real S3-compatible server", () => {
  it("holds a real photo through its signed path, whole", async () => {
    const store = realStore();
    const photo = Uint8Array.from(
      { length: 2 * 1024 * 1024 },
      (_, i) => i % 251
    );
    await store.put("live-test/photo", photo, { mediaType: "image/jpeg" }, ctl);
    expect(await store.get("live-test/photo", ctl)).toEqual(photo);
  });

  // s3rver, a handy local server, reads a v4 signature and does not check it.
  it.skipIf(BLOB_S3_ACCESS_KEY_ID === "S3RVER")(
    "is turned away with a wrong secret",
    async () => {
      const wrong = s3CompatibleDefinition.create({
        env: {
          BLOB_S3_ENDPOINT,
          BLOB_S3_BUCKET,
          BLOB_S3_REGION,
          BLOB_S3_ACCESS_KEY_ID,
          BLOB_S3_SECRET_ACCESS_KEY: "not-the-secret",
        },
        fetch,
        now: Date.now,
        routeFor: () => ({ model: "unused" }),
      });
      await expect(wrong.get("live-test/photo", ctl)).rejects.toMatchObject({
        code: "blob.status",
      });
    }
  );

  afterAll(async () => {
    const store = realStore();
    await Promise.all(
      [
        "live-test",
        "behaviour",
        "one",
        "session-1",
        "session-10",
        "purge-a",
        "purge-ab",
      ].map((prefix) => store.deletePrefix(prefix, ctl))
    );
  });
});
