/**
 * Web Bot Auth's signature base (P7; draft-ietf-webbotauth-httpsig-protocol-01, RFC 9421): the
 * authority as RFC 9421 has it, the `signature-agent` member as a Dictionary String, the draft's
 * parameters, and nothing to sign for an address with no authority.
 */
import { describe, expect, it } from "vitest";
import { authorityOf, signedRequestHeaders } from "@core/ports/web-bot-auth";

const sign = () => new Uint8Array();

describe("Web Bot Auth's headers", () => {
  it("reads the authority as RFC 9421 does: lower case, a port only where it is not the default", () => {
    expect(authorityOf("https://Shop.Example/basket?x=1")).toBe("shop.example");
    expect(authorityOf("https://shop.example:443/")).toBe("shop.example");
    expect(authorityOf("http://shop.example:8080/")).toBe("shop.example:8080");
    expect(authorityOf("data:text/plain,hi")).toBeUndefined();
    expect(authorityOf("not a url")).toBeUndefined();
  });

  it("signs exactly the draft's base, under one label, with its tag and the key's thumbprint", () => {
    const signed: Uint8Array[] = [];
    const headers = signedRequestHeaders({
      url: "https://shop.example/basket",
      agent: "https://agent.example",
      keyid: "thumbprint",
      created: 1_800_000_000,
      expires: 1_800_000_300,
      nonce: "n0nce",
      sign: (bytes) => {
        signed.push(bytes);
        return new Uint8Array([1, 2, 3]);
      },
    });
    const params =
      '("@authority" "signature-agent";key="sig1");created=1800000000;expires=1800000300;keyid="thumbprint";alg="ed25519";nonce="n0nce";tag="web-bot-auth"';
    expect(headers).toEqual({
      "signature-agent": 'sig1="https://agent.example"',
      "signature-input": `sig1=${params}`,
      signature: "sig1=:AQID:",
    });
    expect(new TextDecoder().decode(signed[0])).toBe(
      [
        '"@authority": shop.example',
        '"signature-agent";key="sig1": "https://agent.example"',
        `"@signature-params": ${params}`,
      ].join("\n")
    );
  });

  it("signs nothing for an address with no authority, and refuses an agent that is not printable", () => {
    const common = { keyid: "k", created: 1, expires: 2, sign };
    expect(
      signedRequestHeaders({
        ...common,
        url: "blob:x",
        agent: "https://a.example",
      })
    ).toBeUndefined();
    expect(() =>
      signedRequestHeaders({
        ...common,
        url: "https://a.example/",
        agent: "https://aé.example",
      })
    ).toThrow(TypeError);
  });
});
