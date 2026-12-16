import { describe, expect, it } from "vitest";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { startFakeObjectLock } from "@tests/helpers/fake-object-lock";
import { s3ObjectLockAnchorDefinition } from "./definition";

const env = {
  AUDIT_ANCHOR_S3_ENDPOINT: "https://locked.example",
  AUDIT_ANCHOR_S3_BUCKET: "checkpoints",
  AUDIT_ANCHOR_S3_REGION: "us-east-1",
  AUDIT_ANCHOR_S3_ACCESS_KEY_ID: "contract-test-id",
  AUDIT_ANCHOR_S3_SECRET_ACCESS_KEY: "contract-test-secret",
};

describeAdapterContract("s3-object-lock", {
  definition: s3ObjectLockAnchorDefinition,
  env,
  expectedHost: "locked.example",
  respond: (request) => {
    if (new URL(request.url).searchParams.get("list-type") === "2") {
      return new Response(
        "<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>"
      );
    }
    return new Response(request.method === "GET" ? "{}" : null, {
      headers: {
        "x-amz-object-lock-mode": "COMPLIANCE",
        "x-amz-object-lock-retain-until-date": "2033-01-01T00:00:00.000Z",
      },
    });
  },
  exercise: async (port, ctl) => {
    await port.put(
      "checkpoints/contract/000000000001.json",
      new TextEncoder().encode("{}"),
      { retainUntil: "2033-01-01T00:00:00.000Z" },
      ctl
    );
    await port.get("checkpoints/contract/000000000001.json", ctl);
    await port.list("checkpoints/contract", ctl);
  },
});

describe("the locked bucket, against a fake that keeps S3's promises", () => {
  const ctl = { market: "us", signal: new AbortController().signal };
  const body = new TextEncoder().encode('{"seq":1}');
  const options = { retainUntil: "2033-01-01T00:00:00.000Z" };
  const key = "checkpoints/us-1/000000000001.json";

  function portOn(fake: ReturnType<typeof startFakeObjectLock>) {
    return s3ObjectLockAnchorDefinition.create({
      env,
      fetch: fake.fetch,
      now: Date.now,
      routeFor: () => ({ model: "unused" }),
    });
  }

  it("locks in compliance mode with a checksum, and says until when", async () => {
    const fake = startFakeObjectLock();
    const receipt = await portOn(fake).put(key, body, options, ctl);
    expect(receipt.lockedUntil).toBe(options.retainUntil);
    expect(fake.locked(key)).toEqual({
      mode: "COMPLIANCE",
      until: options.retainUntil,
    });
    expect(fake.requests.every(({ authorized }) => authorized)).toBe(true);
  });

  it("refuses to write a key twice, even with the same bytes", async () => {
    const fake = startFakeObjectLock();
    const port = portOn(fake);
    await port.put(key, body, options, ctl);
    await expect(port.put(key, body, options, ctl)).rejects.toMatchObject({
      code: "anchor.already_there",
    });
    expect(new TextDecoder().decode(await port.get(key, ctl))).toBe(
      '{"seq":1}'
    );
  });

  it("does not believe a store that took the object and did not lock it", async () => {
    const fake = startFakeObjectLock({ ignoresLock: true });
    await expect(
      portOn(fake).put(key, body, options, ctl)
    ).rejects.toMatchObject({ code: "anchor.not_locked" });
  });

  it("a store with no checksum on the request refuses, as S3 does", async () => {
    const fake = startFakeObjectLock();
    const response = await fake.fetch(
      `https://locked.example/checkpoints/${key}`,
      {
        method: "PUT",
        body,
        headers: {
          "x-amz-object-lock-mode": "COMPLIANCE",
          "x-amz-object-lock-retain-until-date": options.retainUntil,
        },
      }
    );
    expect(response.status).toBe(400);
  });

  it("nothing on the port can delete, and the store refuses it anyway", async () => {
    const fake = startFakeObjectLock();
    const port = portOn(fake);
    await port.put(key, body, options, ctl);
    expect(Object.keys(port).toSorted()).toEqual(["get", "list", "put"]);
    const response = await fake.fetch(
      `https://locked.example/checkpoints/${key}`,
      { method: "DELETE" }
    );
    expect(response.status).toBe(403);
  });

  it("lists across pages, and an absent key is undefined", async () => {
    const fake = startFakeObjectLock({ pageSize: 1 });
    const port = portOn(fake);
    await port.put("checkpoints/us-1/000000000001.json", body, options, ctl);
    await port.put("checkpoints/us-1/000000000002.json", body, options, ctl);
    expect(await port.list("checkpoints/us-1", ctl)).toEqual([
      "checkpoints/us-1/000000000001.json",
      "checkpoints/us-1/000000000002.json",
    ]);
    expect(await port.get("checkpoints/us-1/9.json", ctl)).toBeUndefined();
  });

  it("refuses a key that tries to climb out", async () => {
    const fake = startFakeObjectLock();
    await expect(
      portOn(fake).put("../other/thing.json", body, options, ctl)
    ).rejects.toMatchObject({ code: "anchor.bad_key" });
  });
});
