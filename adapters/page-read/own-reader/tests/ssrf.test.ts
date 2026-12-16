import { describe, expect, it } from "vitest";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type { PinnedEgress } from "@core/ports/common";
import { pageReadStopped } from "@core/ports/page-read";
import { assertPublicUrl, createOwnReaderPort } from "../port";

const ctl: Ctl = { market: "us", signal: new AbortController().signal };

function reader(fetcher: typeof fetch, pinnedEgress?: PinnedEgress) {
  const deps: AdapterDeps = {
    env: {},
    fetch: fetcher,
    pinnedEgress,
    now: Date.now,
    routeFor: () => ({ model: "unused" }),
  };
  return createOwnReaderPort(deps);
}

const resolvesTo =
  (...addresses: readonly string[]) =>
  () =>
    Promise.resolve(
      addresses.map((address) => ({
        address,
        family: address.includes(":") ? (6 as const) : (4 as const),
      }))
    );

describe("the address check", () => {
  it.each([
    ["loopback", "http://127.0.0.1/"],
    ["loopback in decimal", "http://2130706433/"],
    ["loopback in hex", "http://0x7f.0.0.1/"],
    ["localhost", "http://localhost:3000/"],
    ["a subdomain of localhost", "http://db.localhost/"],
    ["the cloud metadata address", "http://169.254.169.254/latest/meta-data/"],
    ["a private range", "http://10.0.0.1/"],
    ["another private range", "http://192.168.1.1/"],
    ["IPv6 loopback", "http://[::1]/"],
    ["IPv4 mapped into IPv6", "http://[::ffff:127.0.0.1]/"],
    ["a unique-local IPv6", "http://[fd00::1]/"],
    ["a file", "file:///etc/passwd"],
    ["a data address", "data:text/html,hello"],
    ["a login in the address", "http://user:pass@93.184.216.34/"],
    ["an internal name", "http://service.internal/"],
    ["a dotted form of loopback", "http://127.1/"],
    ["loopback in octal", "http://0177.0.0.1/"],
    ["a mapped address in hex", "http://[::ffff:7f00:1]/"],
    ["an expanded mapped address", "http://[0:0:0:0:0:ffff:7f00:1]/"],
    ["a mapped metadata address", "http://[::ffff:169.254.169.254]/"],
    ["IPv4-compatible in dotted form", "http://[::127.0.0.1]/"],
    ["IPv4-compatible in hex", "http://[::7f00:1]/"],
    ["NAT64 of loopback", "http://[64:ff9b::7f00:1]/"],
    ["NAT64 of the metadata address", "http://[64:ff9b::a9fe:a9fe]/"],
    ["6to4 of loopback", "http://[2002:7f00:1::]/"],
    ["6to4 of the metadata address", "http://[2002:a9fe:a9fe::]/"],
    ["Teredo", "http://[2001:0:4136:e378:8000:63bf:3fff:fdd2]/"],
    ["the IPv6 documentation range", "http://[2001:db8::1]/"],
    ["site-local IPv6", "http://[fec0::1]/"],
    ["IPv6 multicast", "http://[ff02::1]/"],
    ["a discard-only IPv6", "http://[100::1]/"],
    ["link-local IPv6", "http://[fe80::1]/"],
    ["the unspecified IPv6", "http://[::]/"],
    ["Azure's wire server", "http://168.63.129.16/"],
    ["CGNAT", "http://100.64.0.1/"],
    ["the top of CGNAT", "http://100.127.255.254/"],
    ["Alibaba's metadata address", "http://100.100.100.200/"],
    ["IETF protocol assignments", "http://192.0.0.192/"],
    ["TEST-NET-1", "http://192.0.2.1/"],
    ["TEST-NET-2", "http://198.51.100.1/"],
    ["TEST-NET-3", "http://203.0.113.1/"],
    ["benchmarking", "http://198.18.0.1/"],
    ["reserved space", "http://240.0.0.1/"],
    ["multicast", "http://224.0.0.1/"],
    ["a broadcast", "http://255.255.255.255/"],
    ["the zero network", "http://0.0.0.0/"],
    ["a name with a trailing dot", "http://localhost./"],
    ["metadata with a trailing dot", "http://metadata.google.internal./"],
    ["a capitalized name", "http://LOCALHOST/"],
    ["one label, which is a private network's", "http://intranet/"],
    ["a .local name", "http://printer.local/"],
    ["a reverse-lookup name", "http://1.0.0.127.in-addr.arpa/"],
  ])("refuses %s", async (_name, url) => {
    await expect(assertPublicUrl(url)).rejects.toBeInstanceOf(PortError);
  });

  it.each([
    ["the first address past CGNAT", "http://100.128.0.1/"],
    ["the last address before CGNAT", "http://100.63.255.254/"],
    ["public IPv6", "http://[2606:4700::1111]/"],
    ["a mapped public address", "http://[::ffff:93.184.216.34]/"],
    ["the first address past 172.16/12", "http://172.32.0.1/"],
  ])("passes %s", async (_name, url) => {
    await expect(assertPublicUrl(url)).resolves.toBeInstanceOf(URL);
  });

  it("refuses a name that resolves to a private address", async () => {
    await expect(
      assertPublicUrl("http://inward.example/", resolvesTo("10.0.0.1"))
    ).rejects.toMatchObject({ code: "page_read.refused" });
  });

  it("refuses a name when any one of its answers is private", async () => {
    await expect(
      assertPublicUrl(
        "http://split.example/",
        resolvesTo("93.184.216.34", "127.0.0.1")
      )
    ).rejects.toMatchObject({ code: "page_read.refused" });
  });

  it("refuses a name whose lookup fails, the cheapest rebinding there is", async () => {
    await expect(
      assertPublicUrl("http://flaky.example/", () =>
        Promise.reject(new Error("SERVFAIL"))
      )
    ).rejects.toMatchObject({ code: "page_read.refused" });
  });

  it("refuses a name that resolves to nothing", async () => {
    await expect(
      assertPublicUrl("http://empty.example/", resolvesTo())
    ).rejects.toMatchObject({ code: "page_read.refused" });
  });

  it("passes a public address", async () => {
    const url = await assertPublicUrl("https://93.184.216.34/page");
    expect(url.hostname).toBe("93.184.216.34");
  });
});

function pinned(
  resolve: PinnedEgress["resolve"],
  seen: { url: string; address: string }[] = []
): PinnedEgress {
  return {
    resolve,
    fetch: (url, _init, to) => {
      seen.push({ url: url.href, address: to.address });
      return Promise.resolve(
        new Response("x".repeat(500), {
          headers: { "content-type": "text/plain" },
        })
      );
    },
  };
}

const nothingUnpinned = () =>
  Promise.reject(new Error("An unpinned request went out."));

describe("connecting to a name", () => {
  it("goes to the address it checked, and never asks anyone to resolve it again", async () => {
    const seen: { url: string; address: string }[] = [];
    let lookups = 0;
    const port = reader(
      nothingUnpinned,
      pinned(() => {
        lookups += 1;
        return resolvesTo("93.184.216.34")();
      }, seen)
    );
    await port.read({ url: "https://example.com/page" }, ctl);
    expect(seen).toEqual([
      { url: "https://example.com/page", address: "93.184.216.34" },
    ]);
    expect(lookups).toBe(1);
  });

  it("does not open a connection for a name that points inward", async () => {
    const seen: { url: string; address: string }[] = [];
    const port = reader(
      nothingUnpinned,
      pinned(resolvesTo("169.254.169.254"), seen)
    );
    await expect(
      port.read({ url: "http://rebind.example/" }, ctl)
    ).rejects.toMatchObject({ code: "page_read.refused" });
    expect(seen).toEqual([]);
  });

  it("checks a redirect's name the same way, and pins that one too", async () => {
    const seen: { url: string; address: string }[] = [];
    const egress: PinnedEgress = {
      resolve: (host) =>
        host === "first.example"
          ? resolvesTo("93.184.216.34")()
          : resolvesTo("127.0.0.1")(),
      fetch: (url, _init, to) => {
        seen.push({ url: url.href, address: to.address });
        return Promise.resolve(
          new Response(null, {
            status: 302,
            headers: { location: "http://second.example/" },
          })
        );
      },
    };
    await expect(
      reader(nothingUnpinned, egress).read(
        { url: "http://first.example/" },
        ctl
      )
    ).rejects.toMatchObject({ code: "page_read.refused" });
    expect(seen).toEqual([
      { url: "http://first.example/", address: "93.184.216.34" },
    ]);
  });

  it("reaches no name at all where nothing can be pinned", async () => {
    await expect(
      reader(nothingUnpinned).read({ url: "https://example.com/" }, ctl)
    ).rejects.toMatchObject({ code: "page_read.refused" });
  });
});

describe("reading a page", () => {
  it("makes no request at all to a private address", async () => {
    const seen: string[] = [];
    const port = reader((input) => {
      seen.push(new Request(input).url);
      return Promise.resolve(new Response("x"));
    });
    await expect(
      port.read({ url: "http://169.254.169.254/" }, ctl)
    ).rejects.toMatchObject({ code: "page_read.refused" });
    expect(seen).toEqual([]);
  });

  it("checks where a redirect goes before following it", async () => {
    const seen: string[] = [];
    const port = reader((input) => {
      seen.push(new Request(input).url);
      return Promise.resolve(
        new Response(null, {
          status: 302,
          headers: { location: "http://127.0.0.1/admin" },
        })
      );
    });
    await expect(
      port.read({ url: "http://93.184.216.34/" }, ctl)
    ).rejects.toMatchObject({ code: "page_read.refused" });
    expect(seen).toEqual(["http://93.184.216.34/"]);
  });

  describe("with someone to ask about each redirect", () => {
    const redirecting = (seen: string[]) =>
      reader((input) => {
        const { url } = new Request(input);
        seen.push(url);
        return Promise.resolve(
          url.endsWith("/start")
            ? new Response(null, {
                status: 302,
                headers: { location: "http://93.184.216.35/second?secret=1" },
              })
            : new Response("the page itself", {
                headers: { "content-type": "text/plain" },
              })
        );
      });

    it("asks with where it is and where it would go, and follows on a yes", async () => {
      const seen: string[] = [];
      const asked: (readonly [string, string])[] = [];
      const page = await redirecting(seen).read(
        {
          url: "http://93.184.216.34/start",
          mayFollow: (from, to) => {
            asked.push([from, to]);
            return true;
          },
        },
        ctl
      );
      expect(asked).toEqual([
        ["http://93.184.216.34/start", "http://93.184.216.35/second?secret=1"],
      ]);
      expect(page.url).toBe("http://93.184.216.35/second?secret=1");
      expect(seen).toHaveLength(2);
    });

    it("reaches nothing past a no, and no next reader should try it either", async () => {
      const seen: string[] = [];
      await expect(
        redirecting(seen).read(
          {
            url: "http://93.184.216.34/start",
            mayFollow: () => Promise.resolve(false),
          },
          ctl
        )
      ).rejects.toMatchObject({ code: pageReadStopped, retryable: false });
      expect(seen).toEqual(["http://93.184.216.34/start"]);
    });

    it("asks on every hop", async () => {
      const hops = [
        "http://93.184.216.35/a",
        "http://93.184.216.36/b",
        "http://93.184.216.37/c",
      ];
      const asked: string[] = [];
      let at = 0;
      const port = reader(() => {
        const next = hops[at];
        at += 1;
        return Promise.resolve(
          next
            ? new Response(null, { status: 302, headers: { location: next } })
            : new Response("end", { headers: { "content-type": "text/plain" } })
        );
      });
      await port
        .read(
          {
            url: "http://93.184.216.34/",
            mayFollow: (_from, to) => {
              asked.push(to);
              return to !== hops[2];
            },
          },
          ctl
        )
        .catch(() => undefined);
      expect(asked).toEqual(hops);
    });

    it("still checks the address when told to follow", async () => {
      const seen: string[] = [];
      const port = reader((input) => {
        seen.push(new Request(input).url);
        return Promise.resolve(
          new Response(null, {
            status: 302,
            headers: { location: "http://127.0.0.1/admin" },
          })
        );
      });
      await expect(
        port.read({ url: "http://93.184.216.34/", mayFollow: () => true }, ctl)
      ).rejects.toMatchObject({ code: "page_read.refused" });
      expect(seen).toEqual(["http://93.184.216.34/"]);
    });
  });

  it("reads text and a title out of a page, without its scripts", async () => {
    const port = reader(() =>
      Promise.resolve(
        new Response(
          `<html><head><title>Hello &amp; welcome</title><script>steal()</script></head><body><p>${"word ".repeat(60)}</p></body></html>`,
          { headers: { "content-type": "text/html; charset=utf-8" } }
        )
      )
    );
    const page = await port.read({ url: "http://93.184.216.34/" }, ctl);
    expect(page.title).toBe("Hello & welcome");
    expect(page.text).toContain("word word");
    expect(page.text).not.toContain("steal");
    expect(page.complete).toBe(true);
  });

  // Wave 6 leftover 20: a bank's four-line rates page was marked incomplete for being short, and
  // its stated rate was filed as unverified.
  it.each([
    [
      "a short page that says all it has",
      "<h1>North Bank Easy Saver</h1><p>Interest: 4.25% a year, paid monthly.</p><p>Monthly fee: none.</p><p>Minimum to open: 100 dollars.</p>",
      true,
    ],
    [
      "a shell drawn by scripts",
      `<div id="root"></div><script>${"render();".repeat(400)}</script>`,
      false,
    ],
    [
      "a page that waits for a script",
      "<p>Please enable JavaScript to view this page.</p>",
      false,
    ],
    ["a page with no words", "<div></div>", false],
  ])("marks %s complete: %s", async (_name, html, complete) => {
    const port = reader(() =>
      Promise.resolve(
        new Response(html, { headers: { "content-type": "text/html" } })
      )
    );
    const page = await port.read({ url: "http://93.184.216.34/" }, ctl);
    expect(page.complete).toBe(complete);
  });

  it("stops reading at the limit it was given", async () => {
    const port = reader(() =>
      Promise.resolve(
        new Response("a".repeat(5000), {
          headers: { "content-type": "text/plain" },
        })
      )
    );
    const page = await port.read(
      { url: "http://93.184.216.34/", maxBytes: 100 },
      ctl
    );
    expect(page.text).toHaveLength(100);
  });

  it("stops pulling the body at the limit, however much more there is", async () => {
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(1024).fill(97));
      },
    });
    const port = reader(() =>
      Promise.resolve(
        new Response(endless, { headers: { "content-type": "text/plain" } })
      )
    );
    const page = await port.read(
      { url: "http://93.184.216.34/", maxBytes: 4096 },
      ctl
    );
    expect(page.text).toHaveLength(4096);
    // A stream reads ahead by a chunk or so, and no further than that.
    expect(pulled).toBeLessThanOrEqual(6);
  });

  it("lets the next reader try after a block page", async () => {
    const port = reader(() =>
      Promise.resolve(new Response("nope", { status: 403 }))
    );
    await expect(
      port.read({ url: "http://93.184.216.34/" }, ctl)
    ).rejects.toMatchObject({ retryable: true });
  });
});
