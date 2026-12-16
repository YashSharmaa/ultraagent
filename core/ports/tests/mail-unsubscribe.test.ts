/**
 * A sender's own way off its list, read by code from its headers (FJ3): which way a header gives,
 * which addresses count as the public internet, and the one-click POST through a pinned egress that
 * refuses a private host, a redirect and anything but https. Made-up senders in several scripts.
 */
import { describe, expect, it } from "vitest";
import type { PinnedEgress, ResolvedAddress } from "@core/ports/common";
import {
  isPublicAddress,
  oneClickBody,
  postOneClick,
  senderAddressOf,
  senderNameOf,
  unsubscribeWayOf,
} from "@core/ports/mail-unsubscribe";

describe("the way a List-Unsubscribe header gives (RFC 2369, RFC 8058)", () => {
  it("takes the one-click POST only where both headers say so, on https", () => {
    expect(
      unsubscribeWayOf({
        listUnsubscribe:
          "<mailto:leave@lists.kirana.example?subject=stop>, <https://kirana.example/u/9f2c>",
        listUnsubscribePost: "List-Unsubscribe=One-Click",
      })
    ).toEqual({ kind: "one_click", url: "https://kirana.example/u/9f2c" });
    // No Post header: a link is a page to open, so the mail it names is the way.
    expect(
      unsubscribeWayOf({
        listUnsubscribe:
          "<https://kirana.example/u/9f2c>, <mailto:leave@lists.kirana.example?subject=stop>",
        listUnsubscribePost: undefined,
      })
    ).toEqual({
      // DZ2: "a subject or body the header sets is never sent": the way is its address alone.
      kind: "mailto",
      to: "leave@lists.kirana.example",
    });
  });

  it("never posts to http, and falls back to the mail where there is one", () => {
    expect(
      unsubscribeWayOf({
        listUnsubscribe: "<http://old-shop.example/out?id=4>",
        listUnsubscribePost: "List-Unsubscribe=One-Click",
      })
    ).toEqual({ kind: "none" });
    expect(
      unsubscribeWayOf({
        listUnsubscribe:
          "<http://old-shop.example/out?id=4>, <mailto:out-4@old-shop.example>",
        listUnsubscribePost: "List-Unsubscribe=One-Click",
      })
    ).toMatchObject({ kind: "mailto", to: "out-4@old-shop.example" });
  });

  it("says none where a header is missing, empty or only a page with no Post", () => {
    expect(
      unsubscribeWayOf({
        listUnsubscribe: undefined,
        listUnsubscribePost: undefined,
      })
    ).toEqual({ kind: "none" });
    expect(
      unsubscribeWayOf({ listUnsubscribe: "", listUnsubscribePost: "" })
    ).toEqual({ kind: "none" });
    expect(
      unsubscribeWayOf({
        listUnsubscribe: "<https://news.example/preferences>",
        listUnsubscribePost: undefined,
      })
    ).toEqual({ kind: "none" });
  });

  it("keeps a mailto to one plain address, with no header smuggled into it", () => {
    // A line break in the subject would add a header to the mail we send: no subject is kept.
    expect(
      unsubscribeWayOf({
        listUnsubscribe:
          "<mailto:stop@promo.example?subject=x%0D%0ABcc:%20all@else.example>",
        listUnsubscribePost: undefined,
      })
    ).toEqual({ kind: "mailto", to: "stop@promo.example" });
    // Nor the words a sender sets for the mail to say: ours are fixed (DZ2).
    expect(
      unsubscribeWayOf({
        listUnsubscribe:
          "<mailto:ceo@employer.example?subject=Resignation&body=I%20resign%20today>",
        listUnsubscribePost: undefined,
      })
    ).toEqual({ kind: "mailto", to: "ceo@employer.example" });
    // A copy to someone else, or several addresses, is not a list's own address.
    for (const header of [
      "<mailto:stop@promo.example?bcc=boss@work.example>",
      "<mailto:stop@promo.example?cc=boss@work.example>",
      "<mailto:a@promo.example,b@promo.example>",
      "<mailto:not-an-address>",
    ]) {
      expect(
        unsubscribeWayOf({
          listUnsubscribe: header,
          listUnsubscribePost: undefined,
        })
      ).toEqual({ kind: "none" });
    }
  });

  it("names a sender by its From header in any script", () => {
    expect(senderAddressOf("Bazaar Daily <News@Bazaar.example>")).toBe(
      "news@bazaar.example"
    );
    expect(senderNameOf('"बाज़ार डेली" <news@bazaar.example>')).toBe("बाज़ार डेली");
    expect(senderNameOf("<offers@tabi.example>")).toBe("offers@tabi.example");
    expect(senderNameOf("旅のお知らせ <info@tabi.example>")).toBe(
      "旅のお知らせ"
    );
    expect(senderAddressOf("no address here")).toBeUndefined();
  });
});

describe("which addresses are the public internet", () => {
  it("refuses private, loopback, link-local, metadata and mapped private addresses", () => {
    for (const address of [
      "10.1.2.3",
      "127.0.0.1",
      "169.254.169.254",
      "172.20.0.5",
      "192.168.1.10",
      "100.64.0.1",
      "0.0.0.0",
      "168.63.129.16",
      "::1",
      "fe80::1",
      "fd00::5",
      "::ffff:10.0.0.1",
      "2001:db8::1",
      "not an address",
      "999.1.1.1",
    ]) {
      expect({ address, public: isPublicAddress(address) }).toEqual({
        address,
        public: false,
      });
    }
  });

  it("takes public IPv4 and IPv6", () => {
    for (const address of [
      "93.184.216.34",
      "8.8.4.4",
      "2606:4700::6810:84e5",
      "::ffff:93.184.216.34",
    ]) {
      expect({ address, public: isPublicAddress(address) }).toEqual({
        address,
        public: true,
      });
    }
  });
});

/** An egress that resolves from a table and records every request it was asked to make. */
function egressOf(
  names: Readonly<Record<string, readonly string[]>>,
  status = 200
) {
  const made: { url: string; init: RequestInit; to: ResolvedAddress }[] = [];
  const egress: PinnedEgress = {
    resolve: (host) => {
      const found = names[host];
      return found === undefined
        ? Promise.reject(new Error("no such name"))
        : Promise.resolve(
            found.map((address) => ({
              address,
              family: address.includes(":") ? (6 as const) : (4 as const),
            }))
          );
    },
    fetch: (url, init, to) => {
      made.push({ url: url.href, init, to });
      return Promise.resolve(
        new Response(null, {
          status,
          headers:
            status >= 300 && status < 400
              ? { location: "http://10.0.0.1/" }
              : {},
        })
      );
    },
  };
  return { egress, made };
}

const signal = new AbortController().signal;

describe("the one-click POST (RFC 8058)", () => {
  it("posts the fixed body alone, to the address it checked, and follows nothing", async () => {
    const { egress, made } = egressOf({
      "mail.shop.example": ["93.184.216.34"],
    });
    await expect(
      postOneClick(egress, "https://mail.shop.example/u/abc?l=7", signal)
    ).resolves.toBe("accepted");
    expect(made).toHaveLength(1);
    const [only] = made;
    expect(only?.url).toBe("https://mail.shop.example/u/abc?l=7");
    expect(only?.to.address).toBe("93.184.216.34");
    expect(only?.init.method).toBe("POST");
    expect(only?.init.body).toBe(oneClickBody);
    expect(only?.init.redirect).toBe("manual");
    expect(only?.init.credentials).toBe("omit");
    expect(new Headers(only?.init.headers).get("cookie")).toBeNull();
    expect(new Headers(only?.init.headers).get("authorization")).toBeNull();
  });

  it("refuses a host that is an address, a private name or a name pointing inside", async () => {
    const { egress, made } = egressOf({
      "unsub.attacker.example": ["10.0.0.7"],
      "mixed.attacker.example": ["93.184.216.34", "127.0.0.1"],
    });
    const refusedUrls = [
      "https://10.0.0.7/u",
      "https://[::1]/u",
      "https://169.254.169.254/latest/meta-data",
      "https://intranet/u",
      "https://db.internal/u",
      "https://unsub.attacker.example/u",
      "https://mixed.attacker.example/u",
      "http://mail.shop.example/u",
      "https://user:pw@mail.shop.example/u",
    ];
    const outcomes = await Promise.all(
      refusedUrls.map((url) => postOneClick(egress, url, signal))
    );
    expect(outcomes).not.toContain("accepted");
    expect(made).toEqual([]);
  });

  it("counts a redirect as not done, and never follows it to a private address", async () => {
    const { egress, made } = egressOf(
      { "mail.shop.example": ["93.184.216.34"] },
      302
    );
    await expect(
      postOneClick(egress, "https://mail.shop.example/u/abc", signal)
    ).resolves.toBe("refused");
    expect(made).toHaveLength(1);
  });

  it("sends nothing where no name can be checked", async () => {
    await expect(
      postOneClick(undefined, "https://mail.shop.example/u", signal)
    ).resolves.toBe("refused");
  });
});
