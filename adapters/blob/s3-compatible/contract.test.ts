import { expect, it } from "vitest";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { s3CompatibleDefinition } from "./definition";

const copies: { url: string; source: string; body: string }[] = [];

describeAdapterContract("s3-compatible", {
  definition: s3CompatibleDefinition,
  env: {
    BLOB_S3_ENDPOINT: "https://store.example",
    BLOB_S3_BUCKET: "attachments",
    BLOB_S3_REGION: "us-east-1",
    BLOB_S3_ACCESS_KEY_ID: "contract-test-id",
    BLOB_S3_SECRET_ACCESS_KEY: "contract-test-secret",
  },
  expectedHost: "store.example",
  respond: (request) => {
    // A copy is a PUT that names its source and carries no body: the store copies it (C3A5).
    if (request.headers["x-amz-copy-source"] !== undefined) {
      copies.push({
        url: request.url,
        source: request.headers["x-amz-copy-source"],
        body: request.body,
      });
      return new Response("<CopyObjectResult></CopyObjectResult>");
    }
    if (new URL(request.url).searchParams.get("list-type") === "2") {
      return new Response(
        `<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>contract/one</Key><Size>1</Size><LastModified>2026-11-04T00:00:00.000Z</LastModified></Contents></ListBucketResult>`
      );
    }
    return new Response(request.method === "GET" ? "x" : null, {
      status: request.method === "DELETE" ? 204 : 200,
    });
  },
  exercise: async (port, ctl) => {
    await port.put("contract/one", new Uint8Array([1]), {}, ctl);
    await port.get("contract/one", ctl);
    await port.list("contract", ctl);
    await port.copy("contract/one", "held/contract/one", ctl);
    await port.delete("contract/one", ctl);
    await port.deletePrefix("contract", ctl);
  },
});

// After the contract's own case, which ran the exercise above.
it("copies inside the bucket, naming the source and sending no bytes (C3A5)", () => {
  expect(copies).toEqual([
    {
      url: "https://store.example/attachments/held/contract/one",
      source: "/attachments/contract/one",
      body: "",
    },
  ]);
});
