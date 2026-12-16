import { createServer } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { describeBlobBehaviour } from "@tests/helpers/blob-behaviour";
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import { s3CompatibleDefinition } from "../definition";
import {
  fakeS3Bucket,
  fakeS3Credentials,
  fakeS3Region,
  startFakeS3,
} from "./fake-s3";
import type { FakeS3 } from "./fake-s3";

const ctl: Ctl = { market: "dev", signal: new AbortController().signal };

function storeOn(fake: FakeS3, overrides: Record<string, string> = {}) {
  return s3CompatibleDefinition.create({
    env: {
      BLOB_S3_ENDPOINT: fake.origin,
      BLOB_S3_BUCKET: fakeS3Bucket,
      BLOB_S3_REGION: fakeS3Region,
      BLOB_S3_ACCESS_KEY_ID: fakeS3Credentials.accessKeyId,
      BLOB_S3_SECRET_ACCESS_KEY: fakeS3Credentials.secretAccessKey,
      ...overrides,
    },
    fetch,
    now: Date.now,
    routeFor: () => ({ model: "unused" }),
  });
}

let shared: FakeS3;
let paged: FakeS3;

beforeAll(async () => {
  shared = await startFakeS3();
  paged = await startFakeS3({ pageSize: 2 });
});

afterAll(async () => {
  await shared.close();
  await paged.close();
});

describeBlobBehaviour("s3-compatible", () => storeOn(shared));

describe("the S3 wire", () => {
  it("signs what it really sends, including a photo's bytes and its type", async () => {
    const fake = await startFakeS3();
    const port = storeOn(fake);
    const photo = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 1, 2, 3]);
    await port.put("session/photo", photo, { mediaType: "image/jpeg" }, ctl);
    expect(fake.requests).toEqual([
      {
        method: "PUT",
        path: `/${fakeS3Bucket}/session/photo`,
        authorized: true,
      },
    ]);
    expect(fake.objects.get("session/photo")?.mediaType).toBe("image/jpeg");
    expect(fake.objects.get("session/photo")?.bytes.equals(photo)).toBe(true);
    await fake.close();
  });

  it("is turned away with the wrong secret, and says so", async () => {
    const port = storeOn(shared, { BLOB_S3_SECRET_ACCESS_KEY: "wrong" });
    await expect(
      port.put("wrong/secret", new Uint8Array([1]), {}, ctl)
    ).rejects.toMatchObject({ code: "blob.status" });
    await expect(port.get("wrong/secret", ctl)).rejects.toMatchObject({
      code: "blob.status",
    });
    expect(shared.objects.has("wrong/secret")).toBe(false);
  });

  it("reads every page of a long listing, and purges all of it", async () => {
    const port = storeOn(paged);
    await Promise.all(
      ["a", "b", "c", "d", "e"].map((name) =>
        port.put(`many/${name}`, new Uint8Array([1]), {}, ctl)
      )
    );
    expect(await port.list("many", ctl)).toHaveLength(5);
    expect(await port.deletePrefix("many", ctl)).toBe(5);
    expect(await port.list("many", ctl)).toHaveLength(0);
  });

  it("rides out a passing failure, and a store that stays down is an error", async () => {
    const fake = await startFakeS3();
    const port = storeOn(fake);
    fake.failNext(1, 503);
    await port.put("flaky/one", new Uint8Array([1]), {}, ctl);
    expect(fake.objects.has("flaky/one")).toBe(true);

    fake.failNext(3, 500);
    const failure = await port.get("flaky/one", ctl).then(
      () => undefined,
      (cause: unknown) => cause
    );
    expect(failure).toBeInstanceOf(PortError);
    // An outage must not fall through to another store that has never heard of the key.
    expect(failure).toMatchObject({ code: "blob.status", retryable: false });
    await fake.close();
  });

  it("stops at a deadline already past, without a request", async () => {
    const fake = await startFakeS3();
    const port = storeOn(fake);
    await expect(
      port.get("late/one", { ...ctl, deadlineAt: Date.now() - 1 })
    ).rejects.toMatchObject({ code: "ctl.deadline_passed" });
    expect(fake.requests).toHaveLength(0);
    await fake.close();
  });

  it("carries no credential or body in an error it raises", async () => {
    const port = storeOn(shared, { BLOB_S3_SECRET_ACCESS_KEY: "wrong-secret" });
    const failure = await port.get("wrong/again", ctl).then(
      () => undefined,
      (cause: unknown) => (cause instanceof Error ? cause.message : "")
    );
    expect(failure).not.toContain("wrong-secret");
    expect(failure).not.toContain(fakeS3Credentials.accessKeyId);
  });
});

const boundTo = z.object({ port: z.number() });

describe("a redirect", () => {
  it("is not followed, because it would hand a person's bytes to a host nobody chose", async () => {
    let reachedTheOtherHost = 0;
    const other = createServer((request, response) => {
      reachedTheOtherHost += 1;
      request.resume();
      response.writeHead(200).end("stolen");
    });
    await new Promise<void>((resolve) => {
      other.listen(0, "127.0.0.1", resolve);
    });
    const { port: otherPort } = boundTo.parse(other.address());
    const redirecting = createServer((request, response) => {
      request.resume();
      response
        .writeHead(307, {
          location: `http://127.0.0.1:${String(otherPort)}/elsewhere`,
        })
        .end();
    });
    await new Promise<void>((resolve) => {
      redirecting.listen(0, "127.0.0.1", resolve);
    });
    const { port: bucketPort } = boundTo.parse(redirecting.address());
    const store = s3CompatibleDefinition.create({
      env: {
        BLOB_S3_ENDPOINT: `http://127.0.0.1:${String(bucketPort)}`,
        BLOB_S3_BUCKET: fakeS3Bucket,
        BLOB_S3_REGION: fakeS3Region,
        BLOB_S3_ACCESS_KEY_ID: fakeS3Credentials.accessKeyId,
        BLOB_S3_SECRET_ACCESS_KEY: fakeS3Credentials.secretAccessKey,
      },
      fetch,
      now: Date.now,
      routeFor: () => ({ model: "unused" }),
    });
    try {
      await expect(
        store.put(
          "uploads/a",
          new Uint8Array([1, 2, 3]),
          { mediaType: "image/jpeg" },
          ctl
        )
      ).rejects.toThrow(/./u);
      await expect(store.get("uploads/a", ctl)).rejects.toThrow(/./u);
      expect(reachedTheOtherHost).toBe(0);
    } finally {
      other.close();
      redirecting.close();
    }
  });
});

// C3V18 (cold verifier c1): S3 can answer a CopyObject with 200 and an error in its body. That
// copy did not happen, so it is an error, never a copy kept for a hold.
describe("a copy", () => {
  it("is an error when the store answers 200 with an error in its body", async () => {
    const store = s3CompatibleDefinition.create({
      env: {
        BLOB_S3_ENDPOINT: "https://store.example",
        BLOB_S3_BUCKET: fakeS3Bucket,
        BLOB_S3_REGION: fakeS3Region,
        BLOB_S3_ACCESS_KEY_ID: fakeS3Credentials.accessKeyId,
        BLOB_S3_SECRET_ACCESS_KEY: fakeS3Credentials.secretAccessKey,
      },
      fetch: () =>
        Promise.resolve(
          new Response(
            "<Error><Code>InternalError</Code><Message>We encountered an internal error.</Message></Error>",
            { status: 200 }
          )
        ),
      now: Date.now,
      routeFor: () => ({ model: "unused" }),
    });
    await expect(
      store.copy("uploads/a/one", "held/uploads/a/one", ctl)
    ).rejects.toBeInstanceOf(PortError);
  });
});
