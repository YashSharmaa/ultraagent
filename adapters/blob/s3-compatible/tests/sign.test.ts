import { describe, expect, it } from "vitest";
import { sha256Hex, signS3Request } from "../sign";

/** The worked examples in AWS's "Signature Calculations for the Authorization Header". */
const credentials = {
  accessKeyId: "AKIAIOSFODNN7EXAMPLE",
  secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
};
const at = new Date("2013-05-24T00:00:00.000Z");
const host = "https://examplebucket.s3.amazonaws.com";
const emptySha256 =
  "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

function signatureOf(authorization: string | undefined) {
  return /Signature=([0-9a-f]+)/u.exec(authorization ?? "")?.[1];
}

describe("signing a request", () => {
  it("matches AWS's GET Object example", () => {
    const headers = signS3Request(
      {
        method: "GET",
        url: new URL(`${host}/test.txt`),
        headers: { range: "bytes=0-9" },
        payloadSha256: emptySha256,
      },
      credentials,
      "us-east-1",
      at
    );
    expect(signatureOf(headers.authorization)).toBe(
      "f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41"
    );
    expect(headers.authorization).toContain(
      "Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request"
    );
    expect(headers.authorization).toContain(
      "SignedHeaders=host;range;x-amz-content-sha256;x-amz-date"
    );
  });

  it("matches AWS's PUT Object example", () => {
    const body = "Welcome to Amazon S3.";
    const headers = signS3Request(
      {
        method: "PUT",
        url: new URL(`${host}/test%24file.text`),
        headers: {
          date: "Fri, 24 May 2013 00:00:00 GMT",
          "x-amz-storage-class": "REDUCED_REDUNDANCY",
        },
        payloadSha256: sha256Hex(body),
      },
      credentials,
      "us-east-1",
      at
    );
    expect(signatureOf(headers.authorization)).toBe(
      "98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd"
    );
  });

  it("matches AWS's GET Bucket Lifecycle example, with a bare query name", () => {
    const headers = signS3Request(
      {
        method: "GET",
        url: new URL(`${host}/?lifecycle`),
        headers: {},
        payloadSha256: emptySha256,
      },
      credentials,
      "us-east-1",
      at
    );
    expect(signatureOf(headers.authorization)).toBe(
      "fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543"
    );
  });

  it("matches AWS's ListObjects example, with its query sorted", () => {
    const headers = signS3Request(
      {
        method: "GET",
        url: new URL(`${host}/?max-keys=2&prefix=J`),
        headers: {},
        payloadSha256: emptySha256,
      },
      credentials,
      "us-east-1",
      at
    );
    expect(signatureOf(headers.authorization)).toBe(
      "34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7"
    );
  });
});
