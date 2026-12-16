/** Which addresses count as the public internet, which is all the browser may reach. */
import { describe, expect, it } from "vitest";
import { isGlobalAddress } from "../addresses";

describe("the public internet", () => {
  it.each(["8.8.8.8", "2606:4700:4700::1111"])("includes %s", (address) => {
    expect(isGlobalAddress(address)).toBe(true);
  });

  it.each([
    "10.0.0.1",
    "127.0.0.1",
    "169.254.169.254",
    "192.168.1.1",
    "::1",
    "fe80::1",
    "fc00::1",
    // 6to4 carries an IPv4 address inside, which can be one of the above.
    "2002:a9fe:a9fe::1",
    "2002:0808:0808::1",
    "2001:db8::1",
    "::ffff:127.0.0.1",
    "not an address",
  ])("leaves out %s", (address) => {
    expect(isGlobalAddress(address)).toBe(false);
  });
});
