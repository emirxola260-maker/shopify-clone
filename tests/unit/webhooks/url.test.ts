import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The SSRF guard. Every merchant-supplied URL goes through it twice — once when the endpoint is
 * saved and again before each POST — so what it accepts is the whole perimeter. DNS is stubbed here
 * so a test can decide exactly what a host resolves to.
 */

import { assertDeliverableUrl, isPrivateAddress } from "@/server/modules/webhooks/url";

/** A resolver that answers with whatever the test asks for. */
const resolves = (...addresses: string[]) => async () => addresses;
const fails = async () => {
  throw new Error("ENOTFOUND");
};

const PUBLIC = resolves("93.184.216.34");

const reason = async (url: string, lookup = PUBLIC) => {
  try {
    await assertDeliverableUrl(url, lookup);
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
};

/**
 * The same thing through the real resolver. An IP literal never goes to DNS, so this stays hermetic
 * — and it is the only way to test a literal host, because a stub would answer for the hostname the
 * merchant typed instead of for the address it already is.
 */
const reasonForLiteral = async (url: string) => {
  try {
    await assertDeliverableUrl(url);
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
};

beforeEach(() => {
  delete process.env.WEBHOOK_ALLOW_HTTP;
  delete process.env.WEBHOOK_ALLOW_PRIVATE_HOSTS;
});
afterEach(() => {
  delete process.env.WEBHOOK_ALLOW_HTTP;
  delete process.env.WEBHOOK_ALLOW_PRIVATE_HOSTS;
});

describe("what is accepted", () => {
  it("takes an https URL that resolves to a public address", async () => {
    expect(await assertDeliverableUrl("https://example.com/hooks", PUBLIC)).toBe("https://example.com/hooks");
  });

  it("keeps the path and the query", async () => {
    expect(await assertDeliverableUrl("https://example.com/hooks?src=shopcraft", PUBLIC)).toBe("https://example.com/hooks?src=shopcraft");
  });

  it("takes a public IPv6 literal", async () => {
    expect(await reasonForLiteral("https://[2606:4700:4700::1111]/hooks")).toBeNull();
  });
});

describe("what is refused", () => {
  it("refuses http unless the development flag is on", async () => {
    expect(await reason("http://example.com/hooks")).toMatch(/must use https/);
    process.env.WEBHOOK_ALLOW_HTTP = "1";
    expect(await assertDeliverableUrl("http://example.com/hooks", PUBLIC)).toBe("http://example.com/hooks");
  });

  it("refuses anything that isn't http(s)", async () => {
    expect(await reason("ftp://example.com/hooks")).toMatch(/http or https/);
    expect(await reason("file:///etc/passwd")).toMatch(/http or https/);
    expect(await reason("example.com/hooks")).toMatch(/full URL/);
    expect(await reason("")).toMatch(/Enter the URL/);
  });

  it("refuses credentials in the URL", async () => {
    expect(await reason("https://user:pass@example.com/hooks")).toMatch(/username and password/);
  });

  it("refuses a # fragment", async () => {
    expect(await reason("https://example.com/hooks#frag")).toMatch(/fragment/);
  });

  it("refuses a non-default port unless the development flag is on", async () => {
    expect(await reason("https://example.com:8443/hooks")).toMatch(/standard port/);
    process.env.WEBHOOK_ALLOW_HTTP = "1";
    expect(await reason("https://example.com:8443/hooks")).toBeNull();
  });

  it("refuses an over-long URL", async () => {
    expect(await reason(`https://example.com/${"a".repeat(2100)}`)).toMatch(/longer than 2048/);
  });

  it("refuses a host that doesn't resolve", async () => {
    expect(await reason("https://nowhere.invalid/hooks", fails)).toMatch(/doesn't resolve/);
    expect(await reason("https://nowhere.invalid/hooks", resolves())).toMatch(/doesn't resolve/);
  });

  it("refuses every private, loopback, link-local, CGNAT and ULA resolution", async () => {
    for (const address of ["127.0.0.1", "10.1.2.3", "172.16.0.9", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "198.18.0.1", "224.0.0.1", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1"]) {
      expect(await reason("https://rebind.example.com/hooks", resolves(address))).toMatch(/private address/);
    }
  });

  it("refuses an IPv6 literal carrying a private IPv4, whichever way it is spelled", async () => {
    // new URL() rewrites [::ffff:127.0.0.1] to [::ffff:7f00:1], and node's fetch really connects
    // through such a literal, so both spellings have to be refused — not just the dotted one.
    const hosts = [
      "[::ffff:127.0.0.1]", // v4-mapped loopback as typed
      "[::ffff:7f00:1]", // the same address after normalization
      "[::ffff:a9fe:a9fe]", // 169.254.169.254, the cloud metadata service
      "[0:0:0:0:0:ffff:10.0.0.5]", // v4-mapped private, written out in full
      "[::ffff:c0a8:101]", // 192.168.1.1
      "[::127.0.0.1]", // the old v4-compatible form
      "[64:ff9b::7f00:1]", // NAT64 loopback
      "[::1]", // plain IPv6 loopback
      "[fd00::1]",
      "[fe80::1]",
    ];
    for (const host of hosts) {
      expect(await reasonForLiteral(`https://${host}/hook`), host).toMatch(/private address/);
    }
  });

  it("refuses a host where only one of several addresses is private", async () => {
    expect(await reason("https://split.example.com/hooks", resolves("93.184.216.34", "10.0.0.5"))).toMatch(/private address/);
  });

  it("stops checking addresses when the development flag says to", async () => {
    process.env.WEBHOOK_ALLOW_HTTP = "1";
    process.env.WEBHOOK_ALLOW_PRIVATE_HOSTS = "1";
    expect(await assertDeliverableUrl("http://127.0.0.1:4599/hook", fails)).toBe("http://127.0.0.1:4599/hook");
  });

  it("ignores both flags in production, whatever the environment says", async () => {
    // Together they switch the whole guard off, and a delivery's answer is shown in Settings ›
    // Webhooks — so in a deployed environment they would be a non-blind read-SSRF. The docs said
    // "development only"; this is what makes it true.
    vi.stubEnv("NODE_ENV", "production");
    process.env.WEBHOOK_ALLOW_HTTP = "1";
    process.env.WEBHOOK_ALLOW_PRIVATE_HOSTS = "1";
    try {
      expect(await reason("http://127.0.0.1:4599/hook", fails)).toMatch(/https/);
      expect(await reason("http://169.254.169.254/latest/meta-data/", fails)).toMatch(/https/);
      expect(await reason("https://169.254.169.254/latest/meta-data/", resolves("169.254.169.254"))).toMatch(/private address/);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("isPrivateAddress", () => {
  it("lets real public addresses through", () => {
    for (const address of ["93.184.216.34", "8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"]) expect(isPrivateAddress(address)).toBe(false);
  });

  it("lets a v4-mapped public address through", () => {
    for (const address of ["::ffff:93.184.216.34", "::ffff:5db8:d822", "64:ff9b::808:808"]) expect(isPrivateAddress(address), address).toBe(false);
  });

  it("sees through every spelling of an IPv4 carried inside IPv6", () => {
    for (const address of ["::ffff:127.0.0.1", "::ffff:7f00:1", "0:0:0:0:0:ffff:7f00:0001", "::ffff:a9fe:a9fe", "::ffff:0a00:5", "::127.0.0.1", "64:ff9b::a9fe:a9fe", "::", "::1"]) {
      expect(isPrivateAddress(address), address).toBe(true);
    }
  });

  it("refuses anything that isn't an address at all", () => {
    expect(isPrivateAddress("not-an-ip")).toBe(true);
  });
});
