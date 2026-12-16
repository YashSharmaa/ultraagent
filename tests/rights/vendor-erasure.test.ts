/**
 * Reaching what a browser worker left at a vendor, faked at the vendors' own SDKs. No real call
 * to either vendor has been made from this: the real-stack test points them at local fakes.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

interface FarSide {
  readonly NotFoundError: new (message: string) => Error;
  readonly deleted: (readonly string[])[];
  readonly profiles: string[];
  imagesFail: boolean;
  profile: "ok" | "gone" | "down";
  apiKey?: string | undefined;
  blobToken?: string | undefined;
}

const far = vi.hoisted((): FarSide => {
  class NotFoundError extends Error {}
  return {
    NotFoundError,
    deleted: [],
    profiles: [],
    imagesFail: false,
    profile: "ok",
  };
});

vi.mock("@vercel/blob", () => ({
  del: (paths: readonly string[]) => {
    if (far.imagesFail) return Promise.reject(new Error("down"));
    far.deleted.push(paths);
    return Promise.resolve();
  },
}));

vi.mock("@onkernel/sdk", () => ({
  NotFoundError: far.NotFoundError,
  default: class {
    profiles = {
      delete: (name: string) => {
        far.profiles.push(name);
        if (far.profile === "gone") {
          return Promise.reject(new far.NotFoundError("gone"));
        }
        return far.profile === "down"
          ? Promise.reject(new Error("down"))
          : Promise.resolve();
      },
    };
  },
}));

vi.mock("@shared/environment", () => ({
  env: new Proxy(
    {},
    {
      get: (_target, name) => {
        if (name === "KERNEL_API_KEY") return far.apiKey;
        return name === "BLOB_READ_WRITE_TOKEN" ? far.blobToken : undefined;
      },
    }
  ),
}));

const {
  deleteBrowserImages,
  eraseBrowserVendorData,
  kernelProfileNameForWorkspace,
} = await import("@agent/subagents/browser-agent/lib/vendor-erasure");

const signal = new AbortController().signal;

function erase(
  input: {
    hadSessions?: boolean;
    imagePaths?: readonly string[];
    kernelListed?: boolean;
  } = {}
) {
  return eraseBrowserVendorData({
    workspaceId: "w1",
    hadSessions: input.hadSessions ?? true,
    imagePaths: input.imagePaths ?? ["browser-images/a"],
    kernelListed: input.kernelListed,
    signal,
  });
}

beforeEach(() => {
  far.deleted.length = 0;
  far.profiles.length = 0;
  far.imagesFail = false;
  far.profile = "ok";
  far.apiKey = "key";
  far.blobToken = "token";
});

describe("a deletion reaching the browser vendor", () => {
  it("takes the images by path and the profile by this workspace's name", async () => {
    expect(await erase()).toEqual({ failed: [] });
    expect(far.deleted).toEqual([["browser-images/a"]]);
    expect(far.profiles).toEqual([kernelProfileNameForWorkspace("w1")]);
  });

  it("names nobody to the vendor", () => {
    const name = kernelProfileNameForWorkspace("w1");
    expect(name).toMatch(/^agent-[0-9a-f]{40}$/u);
    expect(name).not.toContain("w1");
  });

  it("counts a profile already gone as done", async () => {
    far.profile = "gone";
    expect(await erase()).toEqual({ failed: [] });
  });

  it("says which one failed, and still tries the other", async () => {
    far.profile = "down";
    expect(await erase()).toEqual({ failed: ["browser profile"] });
    expect(far.deleted).toHaveLength(1);

    far.profile = "ok";
    far.imagesFail = true;
    expect(await erase()).toEqual({ failed: ["browser images"] });
    expect(far.profiles.length).toBeGreaterThan(0);
  });

  it("calls that it could not be reached a failure, and never quietly a success", async () => {
    far.apiKey = undefined;
    far.blobToken = undefined;
    expect(await erase()).toEqual({
      failed: ["browser images", "browser profile"],
    });
  });

  it("has no profile to take where no key is set and the market's stack never listed the vendor (finding 72)", async () => {
    far.apiKey = undefined;
    expect(
      await erase({ kernelListed: false }),
      "a vendor nobody here could use held the deletion up"
    ).toEqual({ failed: [] });
    expect(far.profiles).toEqual([]);
  });

  it("still names the profile when the vendor is listed and its key is missing", async () => {
    far.apiKey = undefined;
    expect(await erase({ kernelListed: true })).toEqual({
      failed: ["browser profile"],
    });
  });

  it("leaves the vendor out of it for someone who never had a browser", async () => {
    expect(await erase({ hadSessions: false, imagePaths: [] })).toEqual({
      failed: [],
    });
    expect(far.profiles).toEqual([]);
    expect(far.deleted).toEqual([]);
  });
});

describe("the schedule reaching a browser's images", () => {
  it("asks for nothing when there is nothing past its time", async () => {
    await deleteBrowserImages([], signal);
    expect(far.deleted).toEqual([]);
  });

  it("fails loudly with no store, so their rows stay for the next run", async () => {
    far.blobToken = undefined;
    await expect(deleteBrowserImages(["x"], signal)).rejects.toThrow(
      /not configured/u
    );
  });
});
